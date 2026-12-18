import "dotenv/config";

/**
 * Bring `OpportunityEngagement.confirmedApplications` back in line with the
 * `Application` table.
 *
 * ## Why this exists
 *
 * Confirmed application counts are maintained forward: the application
 * routes call `syncConfirmedApplications` whenever an application is
 * created or its status changes. That is correct from the moment the
 * feature shipped, and silent about everything that happened before it —
 * applications already in the database never triggered a sync, so their
 * listings had no engagement row at all and displayed "0 applications"
 * while a real application existed. The live catalogue had 10 such rows.
 *
 * ## What it is not
 *
 * It does not seed, estimate or invent anything. Every number it writes is
 * `count(Application WHERE appliedAt IS NOT NULL)` for that listing —
 * recounted from the records themselves, exactly as the live path does. A
 * listing with no applications is left alone rather than written as zero,
 * so this never manufactures an engagement row that means nothing.
 *
 * ## Usage
 *
 *   npm run reconcile:engagement            # dry run, writes nothing
 *   npm run reconcile:engagement -- --apply # perform the writes
 */

import { getPrisma } from "../src/server/db";
import { syncConfirmedApplications } from "../src/server/engagement/store";

async function main() {
  const apply = process.argv.includes("--apply");
  const db = getPrisma();

  console.log(
    `\nConfirmed-application reconcile — ${apply ? "APPLYING" : "DRY RUN (pass --apply to write)"}\n` +
      "=".repeat(70),
  );

  // Only listings that actually have applications. Everything else correctly
  // has no engagement row and must keep not having one.
  const withApplications = await db.application.groupBy({
    by: ["opportunityId"],
    where: { appliedAt: { not: null } },
    _count: true,
    orderBy: { _count: { opportunityId: "desc" } },
  });

  if (withApplications.length === 0) {
    console.log("\nNo confirmed applications in the database. Nothing to do.");
    await db.$disconnect();
    return;
  }

  const existing = await db.opportunityEngagement.findMany({
    where: { opportunityId: { in: withApplications.map((a) => a.opportunityId) } },
    select: { opportunityId: true, confirmedApplications: true },
  });
  const stored = new Map(existing.map((e) => [e.opportunityId, e.confirmedApplications]));

  let drifted = 0;
  let fixed = 0;

  for (const row of withApplications) {
    const actual = row._count;
    const current = stored.get(row.opportunityId);

    if (current === actual) continue;
    drifted += 1;

    const listing = await db.opportunity.findUnique({
      where: { id: row.opportunityId },
      select: { title: true },
    });

    console.log(
      `  ${current === undefined ? "no row" : `stored ${current}`} -> ${actual}   ${listing?.title ?? row.opportunityId}`,
    );

    if (apply) {
      const written = await syncConfirmedApplications(row.opportunityId, db);
      if (written !== actual) {
        console.log(`    WARNING: wrote ${written}, expected ${actual}`);
      }
      fixed += 1;
    }
  }

  console.log("=".repeat(70));
  console.log(
    `${withApplications.length} listing(s) have confirmed applications; ` +
      `${drifted} out of date; ${apply ? `${fixed} updated` : "0 updated (dry run)"}`,
  );

  if (drifted > 0 && !apply) {
    console.log("\nRe-run with --apply to write these counts.");
  }

  await db.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
