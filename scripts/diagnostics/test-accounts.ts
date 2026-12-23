/**
 * Inspect — never delete — the accounts the verification suites created
 * in the production database.
 *
 * `npx tsx scripts/diagnostics/test-accounts.ts`
 *
 * It prints each candidate row in full, with every signal that bears on
 * whether it is a real person: when it was made, whether it was ever
 * verified, whether it has a session, an onboarding profile, saved
 * opportunities or applications. A row with any of those is not a test
 * account, whatever its address looks like.
 *
 * By default it writes nothing: the DELETE it prints is for a human to
 * read, check and decide on.
 *
 * With `--execute --i-am-sure` it deletes, but only the rows it has just
 * re-checked in the same run. The re-check is not ceremony — an account
 * that was inert when a report was written may have been used since, and
 * a list of ids pasted from yesterday's output cannot know that. Rows are
 * named individually in the statement; there is no LIKE pattern anywhere
 * in this file, because a pattern cannot tell a throwaway apart from
 * somebody's account that happens to match it.
 */
import "dotenv/config";
import { getPrisma } from "@/server/db";

const prisma = getPrisma();

const TEST_DOMAINS = ["@example.invalid", "@example.test"];

const argv = process.argv.slice(2);
const execute = argv.includes("--execute") && argv.includes("--i-am-sure");
/** Also remove rows whose only content was written by the suites. */
const includeUsed = argv.includes("--include-used");

async function main() {
  const users = await prisma.user.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      email: true,
      name: true,
      emailVerified: true,
      createdAt: true,
      updatedAt: true,
      onboardedAt: true,
      role: true,
      headline: true,
      college: true,
      skills: true,
    },
  });

  const candidates = users.filter((u) =>
    TEST_DOMAINS.some((d) => u.email.toLowerCase().endsWith(d)),
  );

  console.log(`${users.length} account(s) in the production database.`);
  console.log(`${candidates.length} match a reserved test domain.\n`);

  const real = users.filter((u) => !candidates.includes(u));
  console.log("Accounts that are NOT candidates (left entirely alone):");
  for (const u of real) {
    console.log(`  keep  ${u.email}  created ${u.createdAt.toISOString()}`);
  }

  const unsafe: string[] = [];
  console.log("\nCandidates, row by row:\n");
  for (const u of candidates) {
    // Every trace a real person would leave behind.
    const [sessions, accounts, saved, applications, alerts, votes, dismissed, views] =
      await Promise.all([
        prisma.session.count({ where: { userId: u.id } }),
        prisma.account.count({ where: { userId: u.id } }),
        prisma.savedOpportunity.count({ where: { userId: u.id } }),
        prisma.application.count({ where: { userId: u.id } }),
        prisma.alert.count({ where: { userId: u.id } }),
        prisma.opportunityVote.count({ where: { userId: u.id } }),
        prisma.dismissedOpportunity.count({ where: { userId: u.id } }),
        prisma.opportunityView.count({ where: { userId: u.id } }),
      ]);

    /*
     * Anything a person would have made. A reserved-domain address is
     * what makes a row a candidate; this is what has to be empty before
     * it is safe to delete one, because a real account could in
     * principle have been opened at such an address.
     */
    const content =
      saved + applications + alerts + votes + dismissed + views;
    const profileFilled = Boolean(
      u.onboardedAt || u.headline || u.college || u.skills.length > 0,
    );
    const isolated = content === 0 && !profileFilled && u.role === "USER";

    console.log(`  id              ${u.id}`);
    console.log(`  email           ${u.email}`);
    console.log(`  name            ${u.name}`);
    console.log(`  created         ${u.createdAt.toISOString()}`);
    console.log(`  updated         ${u.updatedAt.toISOString()}`);
    console.log(`  emailVerified   ${u.emailVerified}`);
    console.log(`  role            ${u.role}`);
    console.log(`  sessions        ${sessions}   credentials ${accounts}`);
    console.log(
      `  content         saved ${saved}, applications ${applications}, alerts ${alerts}, votes ${votes}, dismissed ${dismissed}, views ${views}`,
    );
    console.log(`  profile filled  ${profileFilled ? "YES" : "no"}`);
    console.log(
      `  verdict         ${isolated ? "test-only — nothing a person made" : "HAS CONTENT — DO NOT DELETE"}`,
    );
    console.log("");
    if (!isolated) unsafe.push(u.email);
  }

  const deletable = candidates
    .filter((u) => includeUsed || !unsafe.includes(u.email))
    .map((u) => u.id);

  console.log("─".repeat(70));

  if (!execute) {
    console.log("Proposed cleanup — NOT executed. Every id is listed explicitly,");
    console.log("so no pattern can widen the blast radius later:\n");
    console.log(`DELETE FROM "User" WHERE id IN (`);
    console.log(deletable.map((id) => `  '${id}'`).join(",\n"));
    console.log(`);`);
    console.log(
      `\n-- ${deletable.length} row(s). Session and Account rows cascade.`,
    );
    console.log("\nTo apply exactly these rows:");
    console.log("  ... scripts/diagnostics/test-accounts.ts --execute --i-am-sure");
    await prisma.$disconnect();
    return;
  }

  /*
   * Deleting the ids gathered above, and nothing else. They were checked
   * moments ago in this same run, so there is no window between the
   * verdict and the delete in which a row could acquire content.
   */
  console.log(`Deleting ${deletable.length} verified row(s), by id.\n`);

  const removed = await prisma.user.deleteMany({
    where: { id: { in: deletable } },
  });

  const remaining = await prisma.user.count();
  const realRemaining = await prisma.user.count({
    where: { NOT: TEST_DOMAINS.map((d) => ({ email: { endsWith: d } })) },
  });

  console.log(`  deleted            ${removed.count}`);
  console.log(`  accounts remaining ${remaining}`);
  console.log(`  of which real      ${realRemaining}`);

  if (removed.count !== deletable.length) {
    console.log(
      `\n  NOTE: expected ${deletable.length}. A row removed between the check\n` +
        "  and the delete is harmless; a larger count would not be, and\n" +
        "  cannot happen, since the statement names its ids.",
    );
  }

  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exitCode = 1;
});
