/**
 * Salary storage: the BIGINT migration, and the false positives that
 * made it necessary.
 *
 *     npm run verify:salary
 *
 * Two things are under test and they are easy to confuse:
 *
 *   1. The column is wide enough. 2,184,000,000 must survive a round trip
 *      to Postgres and back, as a number, serialisable to JSON.
 *   2. The value should never have existed. It came from reading "Our
 *      SDKs are downloaded 26M+ times per month." as a salary. Widening
 *      the column stops the crash; the extraction guards stop the lie.
 *
 * The database section runs inside a transaction that is deliberately
 * rolled back, so a real Postgres round trip is exercised without leaving
 * a row behind.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { SalaryRangeError, salaryToBigInt, salaryToNumber } from "../src/lib/salary";
import {
  classifyMoneySentence,
  extractCompensation,
  type MoneySubject,
} from "../src/server/intelligence/extract/compensation";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

/** The figure that started this. */
const POISON = 2_184_000_000;
/** The old column's ceiling. */
const INT4_MAX = 2_147_483_647;

function conversions() {
  section("Converting across the column boundary");

  check(
    "the figure that overflowed int4 round-trips",
    salaryToNumber(salaryToBigInt(POISON)) === POISON,
    `${POISON}`,
  );
  check("and it is past the old ceiling", POISON > INT4_MAX);

  for (const v of [0, 1, 1000, INT4_MAX, INT4_MAX + 1, POISON, Number.MAX_SAFE_INTEGER]) {
    check(
      `${v} survives number -> bigint -> number`,
      salaryToNumber(salaryToBigInt(v)) === v,
    );
  }

  check("null stays null going in", salaryToBigInt(null) === null);
  check("null stays null coming out", salaryToNumber(null) === null);
  check("undefined is treated as null", salaryToBigInt(undefined) === null);
  check("undefined coming out is null", salaryToNumber(undefined) === null);

  check(
    "zero is preserved, not confused with null",
    salaryToBigInt(0) === BigInt(0) && salaryToNumber(BigInt(0)) === 0,
    "0 is a figure; null is the absence of one",
  );

  check("a negative figure round-trips", salaryToNumber(salaryToBigInt(-500)) === -500);
  check("a bigint passed in is returned as-is", salaryToBigInt(BigInt(123)) === BigInt(123));

  /*
   * Beyond 2^53 a JS number stops being exact. Returning a quietly wrong
   * salary would be worse than failing, because nothing downstream could
   * tell it had happened.
   */
  let threw: unknown = null;
  try {
    salaryToNumber(BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1));
  } catch (error) {
    threw = error;
  }
  check(
    "a figure past 2^53 throws rather than losing precision silently",
    threw instanceof SalaryRangeError,
    threw instanceof Error ? threw.message.slice(0, 60) : String(threw),
  );

  for (const bad of [1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    let t: unknown = null;
    try {
      salaryToBigInt(bad);
    } catch (error) {
      t = error;
    }
    check(`${bad} is rejected rather than rounded`, t instanceof Error);
  }
}

function serialisation() {
  section("JSON serialisation");

  /*
   * This is why the conversion happens at the store boundary at all:
   * JSON.stringify throws outright on a bigint, so a bigint reaching an
   * API response would be a 500, not a formatting problem.
   */
  let bigintThrew = false;
  try {
    JSON.stringify({ salaryMax: BigInt(POISON) });
  } catch {
    bigintThrew = true;
  }
  check(
    "a raw bigint cannot be serialised, which is why it never leaves the store",
    bigintThrew,
  );

  const payload = {
    salaryMin: salaryToNumber(BigInt(90_000)),
    salaryMax: salaryToNumber(BigInt(POISON)),
    salaryCurrency: "INR",
    missing: salaryToNumber(null),
  };
  const json = JSON.stringify(payload);
  check("the converted shape serialises", json.includes(String(POISON)), json.slice(0, 80));

  const parsed = JSON.parse(json) as typeof payload;
  check("and survives a parse unchanged", parsed.salaryMax === POISON);
  check("a null salary serialises as null", parsed.missing === null);
  check(
    "no precision is lost through JSON",
    JSON.parse(JSON.stringify({ v: salaryToNumber(BigInt(Number.MAX_SAFE_INTEGER)) })).v ===
      Number.MAX_SAFE_INTEGER,
  );
}

async function database() {
  section("A real Postgres round trip");

  const cols = await prisma.$queryRawUnsafe<{ table_name: string; column_name: string; data_type: string }[]>(
    `SELECT table_name, column_name, data_type FROM information_schema.columns
     WHERE table_schema = 'public'
       AND column_name IN ('salaryMin','salaryMax','monthlyInrMin','monthlyInrMax')`,
  );
  check(
    "every salary column is bigint",
    cols.length === 6 && cols.every((c) => c.data_type === "bigint"),
    cols.map((c) => `${c.table_name}.${c.column_name}=${c.data_type}`).join(" "),
  );

  /*
   * Written and read back through Prisma, then rolled back. An assertion
   * about the schema is not an assertion that the client can actually
   * carry the value.
   */
  class Rollback extends Error {}
  let roundTripped: number | null = null;
  let readBack: bigint | null = null;

  try {
    await prisma.$transaction(async (tx) => {
      const company = await tx.company.create({
        data: {
          name: `salary-verify-${Date.now()}`,
          slug: `salary-verify-${Date.now()}`,
          mark: "SV",
        },
      });
      const opp = await tx.opportunity.create({
        data: {
          title: "Salary range verification",
          slug: `salary-verify-${Date.now()}`,
          type: "FULL_TIME",
          companyId: company.id,
          applicationUrl: "https://example.invalid/verify",
          salaryMin: salaryToBigInt(90_000),
          salaryMax: salaryToBigInt(POISON),
          salaryCurrency: "INR",
          salaryPeriod: "month",
        },
        select: { id: true, salaryMax: true },
      });
      readBack = opp.salaryMax;
      roundTripped = salaryToNumber(opp.salaryMax);

      // Filtering and sorting must work on the widened column too.
      const found = await tx.opportunity.count({
        where: { id: opp.id, salaryMax: { gte: INT4_MAX } },
      });
      check(
        "a range filter matches a value past the old int4 ceiling",
        found === 1,
        `gte ${INT4_MAX}`,
      );

      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }

  check(
    "the figure that used to throw now writes and reads back exactly",
    roundTripped === POISON,
    `${roundTripped}`,
  );
  check("and comes back from the driver as a bigint", typeof readBack === "bigint");

  const leftOver = await prisma.opportunity.count({
    where: { title: "Salary range verification" },
  });
  check("the verification row was rolled back", leftOver === 0, `${leftOver} left`);

  const stillThere = await prisma.jobIntelligence.count({
    where: { OR: [{ salaryMin: { not: null } }, { salaryMax: { not: null } }] },
  });
  check(
    "existing salary data survived the migration",
    stillThere > 0,
    `${stillThere} intelligence row(s) still carry a salary`,
  );
}

function falsePositives() {
  section("The reason the number existed at all");

  const poisonText =
    "Our SDKs are downloaded 26M+ times per month. We are hiring.\n\n" +
    "Compensation: €90K – €160K • Offers Equity\n\n" +
    "• A USD$500 Home office setup if you're a remote employee.";

  const r = extractCompensation({ description: poisonText });
  check(
    "a download count is no longer read as a salary",
    r.compensation.min !== 26_000_000,
    `min=${r.compensation.min}`,
  );
  check(
    "the real stated pay is found instead",
    r.compensation.min === 90_000 && r.compensation.max === 160_000,
    `${r.compensation.min}-${r.compensation.max} ${r.compensation.currency}`,
  );
  check(
    "no monthly-INR figure is invented from it",
    r.compensation.monthlyInrMin === null,
    "the period is not stated, so it is not normalised",
  );

  const notPay: [string, string][] = [
    ["annual revenue", "Founded in 2008 and profitable since 2014, annual revenue now exceeds $100M."],
    ["a sales target", "• A record of closing $3M+ in new annual revenue in a year."],
    ["a user count", "We serve 5M users per month across 40 countries."],
    ["funding raised", "We raised $250M in Series D funding last year."],
    ["a customer count", "Over 2,000 customers per month trust our platform."],
    /*
     * Sales postings state the number the hire must bring in, in the same
     * currency and shape as pay. These two survived the first round of
     * guards and were found in live data afterwards.
     */
    ["a sales quota", "• 10+ years of public sector sales experience, with a track record of closing $3M+ deals."],
    ["a TCV target", "Annual target of solutioning, selling and delivering €10M+ TCV in Data & AI deals."],
    ["portfolio accountability", "You will take commercial accountability for a portfolio worth £7,000,000 per year."],
  ];
  for (const [label, text] of notPay) {
    const out = extractCompensation({ description: text });
    check(
      `${label} is not compensation`,
      out.compensation.kind === "undisclosed" && out.compensation.min === null,
      `kind=${out.compensation.kind} min=${out.compensation.min}`,
    );
  }

  const realPay: [string, string, number, string | null][] = [
    ["a rupee stipend", "Stipend: ₹50,000 per month for the internship.", 50_000, "INR"],
    ["an LPA package", "CTC: 12 LPA with performance bonus.", 1_200_000, "INR"],
    ["a dollar range", "The salary range for this role is $170,000 - $240,000 per year.", 170_000, "USD"],
    ["an OTE with no period", "The San Francisco, CA OTE range for this role is $170,000 - $240,000.", 170_000, "USD"],
  ];
  for (const [label, text, expectedMin, currency] of realPay) {
    const out = extractCompensation({ description: text });
    check(
      `${label} is still extracted`,
      out.compensation.min === expectedMin && out.compensation.currency === currency,
      `${out.compensation.min} ${out.compensation.currency}`,
    );
  }

  /*
   * A comma means different things in different places. "€1168,50" is
   * one thousand one hundred and sixty-eight euros fifty, and was being
   * read as €116,850 — a hundredfold overstatement. Indian lakh grouping
   * uses two-digit groups too, so the two must not be confused.
   */
  const european = extractCompensation({
    description: "• The compensation is now €1168,50 per month, full-time.",
  }).compensation;
  check(
    "a European decimal comma is not read as thousands",
    european.min === 1169,
    `${european.min} (€1168.50, rounded to whole units)`,
  );

  const lakh = extractCompensation({ description: "Salary: Rs 1,50,000 per month." })
    .compensation;
  check(
    "Indian lakh grouping is still read as grouping",
    lakh.min === 150_000,
    `${lakh.min}`,
  );

  const grouped = extractCompensation({
    description: "The salary range is $170,000 - $240,000 per year.",
  }).compensation;
  check("ordinary thousands grouping is unaffected", grouped.min === 170_000);

  check(
    "every extracted figure is a whole number the integer column can hold",
    [european.min, lakh.min, grouped.min, grouped.max].every(
      (v) => v === null || Number.isInteger(v),
    ),
  );

  /*
   * Benefits are quoted in exactly the shape of a salary — a currency, an
   * amount, often a cadence. What separates them is what the sentence is
   * about, so "allowance" cannot simply be banned: a real salary line may
   * mention one.
   */
  section("Pay, perks and metrics are different things");

  const subjects: [MoneySubject, string, string][] = [
    ["benefit", "a remote-working allowance", "• Remote Working Allowance - Up to €1,250 every two years to set up your home office."],
    ["benefit", "a home-office setup sum", "• A USD$500 Home office setup if you're a remote employee."],
    ["benefit", "a wellness stipend", "Wellness stipend of $1,000 per year to spend on your health."],
    ["benefit", "a learning budget", "A learning budget of €1,500 per year for conferences and books."],
    ["benefit", "an equipment reimbursement", "We reimburse up to ₹60,000 per year for equipment."],
    ["pay", "a salary that mentions a housing allowance", "• The compensation is now €1168,50 per month based on full-time including housing allowance."],
    ["pay", "a salary that mentions relocation", "Salary: ₹18,00,000 per annum, plus a relocation allowance."],
    ["pay", "a bare stipend line", "Stipend: ₹50,000 per month for the internship."],
    ["metric", "company revenue", "Founded in 2008, annual revenue now exceeds $100M."],
    ["metric", "a sales quota", "• 10+ years of sales experience, closing $3M+ deals."],
    ["metric", "a usage statistic", "Our SDKs are downloaded 26M+ times per month."],
  ];

  for (const [expected, label, text] of subjects) {
    const got = classifyMoneySentence(text, /[$₹€£]/.test(text));
    check(`${label} reads as ${expected}`, got === expected, `got ${got}`);
  }

  for (const [expected, label, text] of subjects) {
    const c = extractCompensation({ description: text }).compensation;
    if (expected === "pay") {
      check(`${label} still yields a figure`, c.kind === "paid" && c.min !== null, `${c.min}`);
    } else {
      check(
        `${label} yields no salary`,
        c.kind !== "paid" && c.min === null,
        `kind=${c.kind} min=${c.min}`,
      );
    }
  }

  /*
   * The period must come from the sentence the money is in. A document
   * whose first "per month" belongs to a usage statistic must still find
   * the real monthly figure further down.
   */
  const buried = extractCompensation({
    description:
      "Our SDKs are downloaded 26M+ times per month.\n\n" +
      "• Remote Working Allowance - Up to €1,250 every two years.\n\n" +
      "Stipend: ₹50,000 per month for the internship.",
  }).compensation;
  check(
    "a real pay line is found past an unrelated period and a perk",
    buried.min === 50_000 && buried.currency === "INR" && buried.period === "month",
    `${buried.min} ${buried.currency}/${buried.period}`,
  );

  const noBorrow = extractCompensation({
    description:
      "We raised $250M in funding.\n\nSalary: 50,000 per month, negotiable for the right candidate.",
  }).compensation;
  check(
    "the amount is read from the pay line",
    noBorrow.min === 50_000,
    `${noBorrow.min}`,
  );
  check(
    "but no currency is borrowed from an unrelated funding paragraph",
    noBorrow.currency === null,
    `${noBorrow.currency ?? "null"} — a wrong currency is worse than none, because it gets normalised and filtered on`,
  );
  check(
    "and with no currency there is no invented INR conversion",
    noBorrow.monthlyInrMin === null,
  );

  /* A currency IS borrowed when the sentence it comes from is about pay. */
  const legitimateBorrow = extractCompensation({
    description:
      "Compensation\n\nThe base salary for this role is ₹20,00,000 per annum.\n\nAdditionally, 50,000 per month is paid as a performance incentive.",
  }).compensation;
  check(
    "a currency from another pay sentence may still be used",
    legitimateBorrow.currency === "INR",
    `${legitimateBorrow.currency}`,
  );

  section("The reason the number existed at all (continued)");

  check(
    "an explicitly unpaid role is still unpaid, not undisclosed",
    extractCompensation({ description: "This is an unpaid volunteer position." }).compensation
      .kind === "unpaid",
  );
}

async function main() {
  console.log("Salary storage, conversion and extraction\n");

  conversions();
  serialisation();
  await database();
  falsePositives();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().then(() => process.exit()));
