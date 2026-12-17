import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

/**
 * Removes verification fixtures that leaked into the live catalogue.
 *
 * Guarded three ways, because this deletes: the row must be on
 * `example.invalid` (a reserved TLD that can never resolve, so no real
 * posting can live there), must carry no source reference at all, and
 * must not be admin-managed. Anything failing one of those is reported
 * and left alone.
 */
async function main() {
  const apply = process.argv.includes("--apply");

  const candidates = await prisma.opportunity.findMany({
    where: { applicationUrl: { contains: "example.invalid" } },
    select: {
      id: true,
      title: true,
      applicationUrl: true,
      adminManaged: true,
      createdAt: true,
      _count: { select: { sources: true, applications: true } },
      savedBy: { select: { user: { select: { email: true } } } },
    },
  });

  const safe: string[] = [];
  for (const c of candidates) {
    const reasons: string[] = [];
    if (c._count.sources > 0) reasons.push(`${c._count.sources} source ref(s)`);
    if (c.adminManaged) reasons.push("admin-managed");
    if (c._count.applications > 0) reasons.push(`${c._count.applications} application(s)`);

    /*
     * A save by a verification account is still fixture data. A save by a
     * real person is not, and stops the delete — removing a row silently
     * takes it out of their shortlist.
     */
    const realSavers = c.savedBy.filter(
      (s) => !s.user.email.endsWith("@example.invalid"),
    );
    if (realSavers.length > 0) {
      reasons.push(`saved by ${realSavers.length} real user(s)`);
    } else if (c.savedBy.length > 0) {
      console.log(`         (saved only by ${c.savedBy.length} fixture account(s))`);
    }

    if (reasons.length) {
      console.log(`  KEEP   ${c.title} — ${reasons.join(", ")}`);
    } else {
      console.log(
        `  REMOVE ${c.id}  ${c.title} (${c.createdAt.toISOString().slice(0, 10)}) ${c.applicationUrl}`,
      );
      safe.push(c.id);
    }
  }

  console.log(`\n${candidates.length} fixture row(s), ${safe.length} safe to remove`);

  if (!apply) {
    console.log("Dry run. Pass --apply to delete.");
    return;
  }
  if (safe.length === 0) return;

  const before = await prisma.opportunity.count();

  /*
   * One statement, so it is already atomic: either all six rows go or
   * none does. Dependent rows (source references, saves, views) follow
   * via the schema's cascades rather than being deleted by hand, which
   * keeps this from reaching into tables it was not asked to touch.
   */
  const r = await prisma.$transaction(async (tx) => {
    return tx.opportunity.deleteMany({ where: { id: { in: safe } } });
  });

  const after = await prisma.opportunity.count();
  console.log(`\nDeleted ${r.count} row(s).`);
  console.log(`Opportunities: ${before} -> ${after}`);
  for (const id of safe) console.log(`  deleted: ${id}`);
}

void main()
  .catch((e) => console.error(e))
  .finally(() => prisma.$disconnect().then(() => process.exit()));
