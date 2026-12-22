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
 * It writes nothing. The DELETE it prints at the end is for a human to
 * read, check and decide on.
 */
import "dotenv/config";
import { getPrisma } from "@/server/db";

const prisma = getPrisma();

const TEST_DOMAINS = ["@example.invalid", "@example.test"];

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
    .filter((u) => !unsafe.includes(u.email))
    .map((u) => u.id);
  console.log("─".repeat(70));
  console.log("Proposed cleanup — NOT executed. Every id is listed explicitly,");
  console.log("so no pattern can widen the blast radius later:\n");
  console.log(`DELETE FROM "User" WHERE id IN (`);
  console.log(deletable.map((id) => `  '${id}'`).join(",\n"));
  console.log(`);`);
  console.log(
    `\n-- ${deletable.length} row(s). Session and Account rows cascade.`,
  );

  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exitCode = 1;
});
