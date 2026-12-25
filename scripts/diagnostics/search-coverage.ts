/**
 * What can Explore's search actually find?
 *
 *     npx tsx --conditions=react-server scripts/diagnostics/search-coverage.ts
 *
 * Four questions, one per field a reader might type a word from: does a
 * term that appears only in a listing's **title**, only in its
 * **skills**, only in its **location**, or only in its **description
 * body** find that listing?
 *
 * The first three must work. The fourth is the documented cost of
 * migration `20261223000000_narrow_search_vector`, which removed
 * `descriptionText` from the generated `searchVector` to reclaim ~138 MB
 * on a database that was over its storage allowance. `verify:journey`
 * carries an assertion that predates that migration and fails on it; the
 * right response is to state the trade-off, not to quietly delete the
 * assertion, so this file measures the limitation instead of hiding it.
 *
 * ## How a term is chosen
 *
 * Picking words by hand would prove nothing — it is too easy to choose a
 * word that happens to appear in two fields and call the result whatever
 * you expected. So for each listing the fields are tokenised and a term
 * is accepted only when it appears in the field under test and in **none
 * of the others** on that same row, including the company name. A term
 * that leaks into the title would be found by the title arm and the test
 * would pass for the wrong reason.
 *
 * Rare terms are preferred: a search resolves at most SEARCH_ID_LIMIT
 * ids, so a common word could push the listing past the ceiling and look
 * like a miss that is really a truncation. Truncation is reported
 * separately where it happens.
 *
 * Read-only.
 */
import "dotenv/config";
import { getPrisma } from "@/server/db";
import { searchIds } from "@/server/catalog/search";

const prisma = getPrisma();

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

/** Words worth searching for: long enough to be distinctive, letters only. */
function tokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z]+/)) {
    if (raw.length >= 6 && raw.length <= 20) out.add(raw);
  }
  return [...out];
}

interface Row {
  id: string;
  title: string;
  location: string | null;
  city: string | null;
  country: string | null;
  skills: string[];
  descriptionText: string | null;
  company: { name: string };
}

/**
 * A term in `field` that appears nowhere else on the row.
 *
 * Returns the rarest such term across the catalogue, so the listing is
 * not pushed out of the result ceiling by a word thousands of rows share.
 */
async function exclusiveTerm(
  row: Row,
  field: "title" | "skills" | "location" | "descriptionText",
): Promise<{ term: string; frequency: number } | null> {
  const fieldText =
    field === "skills"
      ? row.skills.join(" ")
      : field === "location"
        ? [row.location, row.city, row.country].filter(Boolean).join(" ")
        : field === "title"
          ? row.title
          : row.descriptionText;

  const others = (
    [
      ["title", row.title],
      ["skills", row.skills.join(" ")],
      ["location", [row.location, row.city, row.country].filter(Boolean).join(" ")],
      ["descriptionText", row.descriptionText],
      ["company", row.company.name],
    ] as const
  )
    .filter(([name]) => name !== field)
    .flatMap(([, text]) => tokens(text));

  const forbidden = new Set(others);
  const candidates = tokens(fieldText).filter((t) => !forbidden.has(t));
  if (candidates.length === 0) return null;

  // Rarest first, measured against the catalogue rather than guessed at.
  let best: { term: string; frequency: number } | null = null;
  for (const term of candidates.slice(0, 12)) {
    const frequency = await prisma.opportunity.count({
      where: { title: { contains: term, mode: "insensitive" } },
    });
    if (!best || frequency < best.frequency) best = { term, frequency };
    if (frequency <= 1) break;
  }
  return best;
}

async function probe(
  label: string,
  field: "title" | "skills" | "location" | "descriptionText",
  rows: Row[],
  expectFound: boolean,
) {
  for (const row of rows) {
    const picked = await exclusiveTerm(row, field);
    if (!picked) continue;

    const matches = await searchIds(prisma, picked.term);
    if (matches === null) continue; // all stopwords; try the next listing

    const found = matches.ids.includes(row.id);
    const detail = `"${picked.term}" → ${matches.ids.length} hit(s)${
      matches.truncated ? " (truncated)" : ""
    }, target ${found ? "found" : "absent"}`;

    if (expectFound) {
      check(label, found, detail);
    } else {
      // Not a pass or a failure — the documented trade-off, measured.
      console.log(
        `  ${found ? "UNEXPECTED" : "LIMIT"}  ${label} — ${detail}`,
      );
      if (found) failed++;
    }
    return { term: picked.term, found, row };
  }
  console.log(`  SKIP  ${label} — no listing had a term unique to this field`);
  return null;
}

async function main() {
  console.log("=".repeat(76));
  console.log("Explore search coverage, field by field");
  console.log("=".repeat(76));

  const rows = (await prisma.opportunity.findMany({
    where: {
      publication: "PUBLISHED" as never,
      descriptionText: { not: null },
      NOT: { skills: { isEmpty: true } },
    },
    select: {
      id: true,
      title: true,
      location: true,
      city: true,
      country: true,
      skills: true,
      descriptionText: true,
      company: { select: { name: true } },
    },
    take: 40,
  })) as Row[];

  console.log(`\n${rows.length} candidate listing(s) with a title, skills, a place and a body\n`);
  if (rows.length === 0) {
    console.log("Nothing to measure. Seed the database first.");
    process.exit(2);
  }

  console.log("Fields the search is expected to reach:");
  await probe("a term only in the title finds the listing", "title", rows, true);
  await probe("a term only in the skills finds the listing", "skills", rows, true);
  await probe("a term only in the location finds the listing", "location", rows, true);

  console.log("\nThe documented trade-off:");
  const body = await probe(
    "a term only in the description body",
    "descriptionText",
    rows,
    false,
  );

  if (body && !body.found) {
    console.log(
      "\n  That is migration 20261223000000_narrow_search_vector working as\n" +
        "  written: the generated column covers title (A), skills (B) and\n" +
        "  location (C), and the two ILIKE arms cover title and company name.\n" +
        "  No arm reads descriptionText, so a word that appears only in the\n" +
        "  body is unreachable. It bought ~138 MB on a database over its\n" +
        "  allowance. This is a product decision, not a defect.",
    );
  }

  console.log("\n" + "=".repeat(76));
  console.log(`${passed} passed, ${failed} failed`);
  await prisma.$disconnect();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error("\nprobe failed:", error);
  await prisma.$disconnect().catch(() => {});
  process.exit(2);
});
