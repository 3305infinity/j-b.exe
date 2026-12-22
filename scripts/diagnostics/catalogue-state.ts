/**
 * Catalogue totals, for before/after comparison across an operation.
 *
 *     npm run db:state
 */
import "dotenv/config";

import { createScriptPrisma } from "../lib/db";

const prisma = createScriptPrisma();
const LIVE = {
  lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] as never[] },
  publication: "PUBLISHED" as never,
};

async function main() {
  const live = await prisma.opportunity.count({ where: LIVE });
  const india = await prisma.opportunity.count({ where: { ...LIVE, country: "India" } });
  console.log(`  live opportunities:        ${live}`);
  console.log(`  live with country = India: ${india}`);

  for (const id of ["workday", "fresherflow", "dreamwork", "speedyapply", "lampzi"]) {
    const n = await prisma.opportunity.count({
      where: { ...LIVE, sources: { some: { sourceId: id } } },
    });
    const src = await prisma.source.findUnique({ where: { id } });
    console.log(`  ${id.padEnd(14)} live=${String(n).padStart(5)}  health=${src?.health ?? "-"}`);
  }

  const boards = await prisma.sourceBoard.findMany({
    where: { sourceId: "workday" },
    select: { boardIdentifier: true, lastJobCount: true, consecutiveFailures: true },
  });
  for (const b of boards) {
    console.log(`    board ${b.boardIdentifier.padEnd(38)} jobs=${b.lastJobCount} failures=${b.consecutiveFailures}`);
  }

  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  await prisma.$disconnect();
  process.exit(1);
});
