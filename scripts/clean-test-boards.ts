/**
 * Removes ATS vendor demo/test boards and anything they ingested.
 *
 *     npm run clean:boards            # dry run, prints what it would do
 *     npm run clean:boards -- --apply
 *
 * ## What these are
 *
 * `lever/leverdemo` is Lever's own public demonstration board. It answers
 * like any customer board, so the prober accepted it and ingestion
 * faithfully imported ten postings — "Dentist", "Stephanie Test Posting
 * A", "Sales Engineer AH". They are real rows describing jobs that do not
 * exist, and they are published, which means a user can open one.
 *
 * `greenhouse/inttest-sibling` came from an integration test.
 *
 * Neither is a bug in ingestion: both boards really do serve those
 * postings. The mistake was registering them, so the fix is to remove the
 * board and what it brought in.
 *
 * ## The guards
 *
 * Deleting catalogue rows is irreversible, so each one is checked
 * individually and the whole thing refuses rather than proceeding if any
 * check fails:
 *
 *   - no saves, applications, views, dismissals or notifications — any of
 *     those means a real person touched it;
 *   - not admin-managed and not hand-created by a user;
 *   - every source reference points at the board being removed, so a
 *     listing that also came from a legitimate board is never taken with
 *     it.
 *
 * Anything that fails a check is reported and left alone.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const APPLY = process.argv.includes("--apply");

const TARGETS = [
  {
    sourceId: "greenhouse",
    boardIdentifier: "inttest-sibling",
    why: "Created by an integration test; never synced, no listings.",
  },
  {
    sourceId: "lever",
    boardIdentifier: "leverdemo",
    why: "Lever's public demo board; its postings are fictional.",
  },
] as const;

function heading(t: string) {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

interface Verdict {
  id: string;
  title: string;
  safe: boolean;
  reasons: string[];
}

async function main() {
  const deletableOpportunityIds: string[] = [];
  const blocked: Verdict[] = [];
  const boardIdsToDelete: { id: string; label: string }[] = [];

  for (const target of TARGETS) {
    heading(`${target.sourceId}/${target.boardIdentifier}`);
    console.log(`  ${target.why}`);

    const board = await prisma.sourceBoard.findFirst({
      where: { sourceId: target.sourceId, boardIdentifier: target.boardIdentifier },
      select: { id: true, enabled: true, lastJobCount: true, createdAt: true },
    });

    if (!board) {
      console.log("  Board not present. Nothing to do.");
      continue;
    }
    console.log(
      `  board ${board.id}  enabled=${board.enabled}  lastJobCount=${board.lastJobCount ?? "-"}  created=${board.createdAt.toISOString().slice(0, 10)}`,
    );
    boardIdsToDelete.push({
      id: board.id,
      label: `${target.sourceId}/${target.boardIdentifier}`,
    });

    const refs = await prisma.opportunitySource.findMany({
      where: {
        sourceId: target.sourceId,
        externalUrl: { contains: `/${target.boardIdentifier}/` },
      },
      select: { opportunityId: true },
    });
    const ids = [...new Set(refs.map((r) => r.opportunityId))];
    console.log(`  listings ingested from it: ${ids.length}`);

    for (const id of ids) {
      const o = await prisma.opportunity.findUnique({
        where: { id },
        select: {
          id: true,
          title: true,
          adminManaged: true,
          createdByUserId: true,
          sources: { select: { sourceId: true, externalUrl: true } },
          _count: {
            select: {
              savedBy: true,
              applications: true,
              views: true,
              dismissedBy: true,
              notifications: true,
            },
          },
        },
      });
      if (!o) continue;

      const reasons: string[] = [];
      if (o.adminManaged) reasons.push("admin-managed");
      if (o.createdByUserId) reasons.push("created by a user");
      if (o._count.savedBy > 0) reasons.push(`saved by ${o._count.savedBy}`);
      if (o._count.applications > 0) reasons.push(`${o._count.applications} application(s)`);
      if (o._count.views > 0) reasons.push(`${o._count.views} view(s)`);
      if (o._count.dismissedBy > 0) reasons.push(`dismissed by ${o._count.dismissedBy}`);
      if (o._count.notifications > 0) reasons.push(`${o._count.notifications} notification(s)`);

      // The one that matters most: never delete a listing a legitimate
      // board also supplies.
      const foreign = o.sources.filter(
        (s) => !s.externalUrl.includes(`/${target.boardIdentifier}/`),
      );
      if (foreign.length > 0) {
        reasons.push(`also sourced from ${foreign.map((f) => f.sourceId).join(", ")}`);
      }

      if (reasons.length === 0) {
        deletableOpportunityIds.push(o.id);
      } else {
        blocked.push({ id: o.id, title: o.title, safe: false, reasons });
      }
    }
  }

  heading("Verdict");
  console.log(`  safe to delete:   ${deletableOpportunityIds.length} listing(s)`);
  console.log(`  blocked:          ${blocked.length} listing(s)`);
  console.log(`  boards to remove: ${boardIdsToDelete.length}`);

  for (const b of blocked) {
    console.log(`\n  KEEP ${b.id} "${b.title}"`);
    for (const r of b.reasons) console.log(`       - ${r}`);
  }

  if (blocked.length > 0) {
    console.log(
      "\n  Refusing to delete anything while a listing fails a safety check.",
    );
    console.log("  Review the entries above first.");
    return;
  }

  if (!APPLY) {
    console.log("\nDry run. Pass --apply to delete.");
    return;
  }

  heading("Deleting");

  const result = await prisma.$transaction(async (tx) => {
    // Child rows first; the schema may not cascade everywhere.
    const intel = await tx.jobIntelligence.findMany({
      where: { opportunityId: { in: deletableOpportunityIds } },
      select: { id: true },
    });
    const intelIds = intel.map((i) => i.id);

    const fields = await tx.extractedField.deleteMany({
      where: { jobIntelligenceId: { in: intelIds } },
    });
    const skills = await tx.jobSkill.deleteMany({
      where: { jobIntelligenceId: { in: intelIds } },
    });
    const intelDeleted = await tx.jobIntelligence.deleteMany({
      where: { opportunityId: { in: deletableOpportunityIds } },
    });
    const history = await tx.extractionHistory.deleteMany({
      where: { opportunityId: { in: deletableOpportunityIds } },
    });
    const sources = await tx.opportunitySource.deleteMany({
      where: { opportunityId: { in: deletableOpportunityIds } },
    });
    const opportunities = await tx.opportunity.deleteMany({
      where: { id: { in: deletableOpportunityIds } },
    });
    const boards = await tx.sourceBoard.deleteMany({
      where: { id: { in: boardIdsToDelete.map((b) => b.id) } },
    });

    return {
      fields: fields.count,
      skills: skills.count,
      intel: intelDeleted.count,
      history: history.count,
      sources: sources.count,
      opportunities: opportunities.count,
      boards: boards.count,
    };
  });

  console.log(`  extractedField     ${result.fields}`);
  console.log(`  jobSkill           ${result.skills}`);
  console.log(`  jobIntelligence    ${result.intel}`);
  console.log(`  extractionHistory  ${result.history}`);
  console.log(`  opportunitySource  ${result.sources}`);
  console.log(`  opportunity        ${result.opportunities}`);
  console.log(`  sourceBoard        ${result.boards}`);

  console.log("\n  deleted opportunity ids:");
  for (const id of deletableOpportunityIds) console.log(`    ${id}`);
  console.log("  deleted boards:");
  for (const b of boardIdsToDelete) console.log(`    ${b.label} (${b.id})`);
}

void main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().then(() => process.exit()));
