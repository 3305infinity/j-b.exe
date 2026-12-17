/**
 * Catalogue reconciliation — what is actually in the catalogue, and what
 * is wrong with it.
 *
 *     npm run reconcile
 *
 * Gate 1 of the employer-first crawler work. Before adding a crawler that
 * discovers companies automatically, there has to be an honest baseline:
 * how many opportunities exist, where they came from, how fresh they are,
 * and which of them the catalogue is currently getting wrong.
 *
 * This is deliberately a *reconciliation*, not a dashboard. Counting rows
 * is the easy half; the half that matters is the discrepancy list at the
 * end, because every one of those is a listing a user could act on and be
 * misled by. It reports and never writes — fixing is a separate, reviewed
 * step.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { SOURCE_CATALOG } from "../src/lib/sources/catalog";
import { getConnector } from "../src/server/ingestion/registry";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const DAY = 86_400_000;

function heading(title: string) {
  console.log(`\n\x1b[1m${title}\x1b[0m`);
}

function row(label: string, value: string | number, note = "") {
  console.log(`  ${String(label).padEnd(38)} ${String(value).padStart(8)}${note ? `  ${note}` : ""}`);
}

/** Discrepancies worth a human's attention, collected as we go. */
const problems: { severity: "high" | "medium" | "low"; text: string }[] = [];
const flag = (severity: "high" | "medium" | "low", text: string) =>
  problems.push({ severity, text });

async function catalogueShape() {
  heading("1. Catalogue size and shape");

  const total = await prisma.opportunity.count();
  row("opportunities", total);

  const byLifecycle = await prisma.opportunity.groupBy({
    by: ["lifecycle"],
    _count: { _all: true },
  });
  for (const g of byLifecycle) {
    row(`  lifecycle ${g.lifecycle}`, g._count._all);
  }

  const byPublication = await prisma.opportunity.groupBy({
    by: ["publication"],
    _count: { _all: true },
  });
  for (const g of byPublication) {
    row(`  publication ${g.publication}`, g._count._all);
  }

  heading("2. Category distribution");
  const byType = await prisma.opportunity.groupBy({
    by: ["type"],
    _count: { _all: true },
    orderBy: { _count: { id: "desc" } },
  });
  for (const g of byType) {
    const pct = total ? ((g._count._all / total) * 100).toFixed(1) : "0";
    row(g.type, g._count._all, `${pct}%`);
  }

  /*
   * The whole product is India-first, so a category that exists globally
   * but not in India is a coverage hole even when the headline count
   * looks healthy.
   */
  heading("3. India coverage, by category");
  const india = await prisma.opportunity.count({ where: { country: "India" } });
  row("India opportunities", india, total ? `${((india / total) * 100).toFixed(1)}% of catalogue` : "");
  const indiaByType = await prisma.opportunity.groupBy({
    by: ["type"],
    where: { country: "India" },
    _count: { _all: true },
    orderBy: { _count: { id: "desc" } },
  });
  const indiaMap = new Map(indiaByType.map((g) => [g.type, g._count._all]));
  for (const g of byType) {
    const n = indiaMap.get(g.type) ?? 0;
    row(`  ${g.type}`, n, n === 0 ? "<- no India coverage" : "");
    if (n === 0) {
      flag("medium", `No India opportunities at all in category ${g.type}.`);
    }
  }

  return { total, india };
}

async function sources() {
  heading("4. Sources: configured, implemented, producing");

  const rows = await prisma.source.findMany({
    select: {
      id: true,
      enabled: true,
      health: true,
      lastSuccessfulSyncAt: true,
      lastFailureAt: true,
      lastError: true,
      consecutiveFailures: true,
      _count: { select: { jobRefs: true, boards: true } },
    },
    orderBy: { id: "asc" },
  });

  const now = Date.now();
  let producing = 0;

  console.log(
    `  ${"source".padEnd(20)}${"listings".padStart(9)}${"boards".padStart(8)}${"last ok".padStart(10)}  health`,
  );
  for (const s of rows) {
    const listings = s._count.jobRefs;
    if (listings > 0) producing++;

    const ageDays = s.lastSuccessfulSyncAt
      ? Math.floor((now - s.lastSuccessfulSyncAt.getTime()) / DAY)
      : null;
    const age = ageDays === null ? "never" : `${ageDays}d`;

    const implemented = Boolean(getConnector(s.id));
    const notes: string[] = [];
    if (!implemented) notes.push("no connector");
    if (s.consecutiveFailures > 0) notes.push(`${s.consecutiveFailures} fails`);

    console.log(
      `  ${s.id.padEnd(20)}${String(listings).padStart(9)}${String(s._count.boards).padStart(8)}${age.padStart(10)}  ${s.health}${notes.length ? `  (${notes.join(", ")})` : ""}`,
    );

    /*
     * An enabled source that has never produced a listing is the quiet
     * failure this whole exercise exists to catch: it looks configured
     * on the dashboard and contributes nothing.
     */
    if (s.enabled && implemented && listings === 0) {
      flag(
        "high",
        `Source "${s.id}" is enabled and has a connector but has never produced a listing.`,
      );
    }
    if (s.enabled && implemented && ageDays !== null && ageDays > 7) {
      flag(
        "medium",
        `Source "${s.id}" last synced successfully ${ageDays} days ago.`,
      );
    }
    if (s.consecutiveFailures >= 3) {
      flag(
        "high",
        `Source "${s.id}" has failed ${s.consecutiveFailures} times in a row: ${(s.lastError ?? "no error recorded").slice(0, 120)}`,
      );
    }
  }

  row("", "");
  row("sources in catalog", SOURCE_CATALOG.length);
  row("sources in database", rows.length);
  row("with a connector", rows.filter((s) => getConnector(s.id)).length);
  row("producing listings", producing);

  const missing = SOURCE_CATALOG.filter(
    (m) => !rows.some((r) => r.id === m.id),
  );
  if (missing.length) {
    flag(
      "medium",
      `${missing.length} catalog source(s) have no database row: ${missing.map((m) => m.id).join(", ")}. Run seedRegistry.`,
    );
  }
}

async function boards() {
  heading("5. Boards");

  const total = await prisma.sourceBoard.count();
  const enabled = await prisma.sourceBoard.count({ where: { enabled: true } });
  const neverSynced = await prisma.sourceBoard.count({
    where: { lastSuccessfulSyncAt: null },
  });
  const failing = await prisma.sourceBoard.count({
    where: { consecutiveFailures: { gte: 3 } },
  });
  const empty = await prisma.sourceBoard.count({
    where: { lastJobCount: 0, lastSuccessfulSyncAt: { not: null } },
  });

  row("registered", total);
  row("enabled", enabled);
  row("never synced", neverSynced, neverSynced ? "<- registered but unused" : "");
  row("failing (3+ consecutive)", failing);
  row("synced but empty", empty);

  if (neverSynced > 0) {
    flag(
      "medium",
      `${neverSynced} board(s) are registered but have never been synced — they contribute nothing until a run picks them up.`,
    );
  }
  if (failing > 0) {
    const worst = await prisma.sourceBoard.findMany({
      where: { consecutiveFailures: { gte: 3 } },
      select: { sourceId: true, boardIdentifier: true, consecutiveFailures: true, lastError: true },
      orderBy: { consecutiveFailures: "desc" },
      take: 5,
    });
    for (const b of worst) {
      flag(
        "medium",
        `Board ${b.sourceId}/${b.boardIdentifier} has failed ${b.consecutiveFailures} times: ${(b.lastError ?? "").slice(0, 100)}`,
      );
    }
  }
}

async function freshnessAndLifecycle() {
  heading("6. Freshness and lifecycle");

  const now = new Date();

  /*
   * The headline correctness bug for a job board: a listing whose
   * deadline has passed but which still shows as open. Every one of
   * these sends somebody to an application that closed.
   */
  const expiredButActive = await prisma.opportunity.count({
    where: { lifecycle: "ACTIVE" as never, deadline: { lt: now } },
  });
  row("ACTIVE but past deadline", expiredButActive, expiredButActive ? "<- should be closed" : "");
  if (expiredButActive > 0) {
    flag(
      "high",
      `${expiredButActive} ACTIVE listing(s) have a deadline in the past. They are still being shown as open.`,
    );
  }

  for (const days of [7, 30, 90]) {
    const stale = await prisma.opportunity.count({
      where: {
        lifecycle: "ACTIVE" as never,
        lastSeenAt: { lt: new Date(now.getTime() - days * DAY) },
      },
    });
    row(`ACTIVE, not seen in ${days}d`, stale);
    if (days === 90 && stale > 0) {
      flag(
        "high",
        `${stale} ACTIVE listing(s) have not been seen by any source in 90 days. Their source has stopped carrying them.`,
      );
    }
  }

  const noDeadline = await prisma.opportunity.count({
    where: { lifecycle: "ACTIVE" as never, deadline: null },
  });
  row("ACTIVE with no deadline", noDeadline, "expected for rolling jobs");

  const closed = await prisma.opportunity.count({
    where: { lifecycle: "CLOSED" as never },
  });
  row("CLOSED (history preserved)", closed);
}

async function provenance() {
  heading("7. Provenance and duplication");

  const refs = await prisma.opportunitySource.count();
  const withRefs = await prisma.opportunity.count({
    where: { sources: { some: {} } },
  });
  const orphans = await prisma.opportunity.count({
    where: { sources: { none: {} } },
  });

  row("source references", refs);
  row("opportunities with >=1 source", withRefs);
  row("opportunities with no source", orphans, orphans ? "<- admin-created or orphaned" : "");

  /*
   * Multi-source provenance is the signal that cross-source dedupe is
   * actually working: the same role found on an ATS board and on an
   * aggregator should be one opportunity carrying two references.
   */
  const multi = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*)::bigint AS count FROM (
      SELECT "opportunityId"
      FROM "OpportunitySource"
      GROUP BY "opportunityId"
      HAVING COUNT(*) > 1
    ) t
  `;
  const multiCount = Number(multi[0]?.count ?? 0);
  row("carried by 2+ sources", multiCount, "cross-source merges");

  if (withRefs > 0 && multiCount === 0) {
    flag(
      "medium",
      "No opportunity is carried by more than one source — cross-source deduplication has never actually merged anything.",
    );
  }

  /*
   * A genuine duplicate: two distinct opportunities sharing one
   * application URL. Expected for portals (one apply page, many schemes),
   * so those are excluded via the self-identifying flag.
   */
  const selfIdentifying = SOURCE_CATALOG.filter((s) => s.selfIdentifying).map(
    (s) => s.id,
  );
  const dupUrls = await prisma.$queryRaw<
    { applicationUrl: string; count: bigint }[]
  >`
    SELECT o."applicationUrl", COUNT(*)::bigint AS count
    FROM "Opportunity" o
    WHERE NOT EXISTS (
      SELECT 1 FROM "OpportunitySource" os
      WHERE os."opportunityId" = o.id
        AND os."sourceId" = ANY(${selfIdentifying}::text[])
    )
    GROUP BY o."applicationUrl"
    HAVING COUNT(*) > 1
    ORDER BY COUNT(*) DESC
    LIMIT 5
  `;
  const dupTotal = dupUrls.reduce((n, d) => n + Number(d.count), 0);
  row("sharing an application URL", dupTotal, dupUrls.length ? "(top 5 shown below)" : "none");
  for (const d of dupUrls) {
    console.log(`      ${Number(d.count)}x  ${d.applicationUrl.slice(0, 90)}`);
    flag(
      "medium",
      `${Number(d.count)} separate opportunities share the application URL ${d.applicationUrl.slice(0, 80)}`,
    );
  }
}

async function discovery() {
  heading("8. Discovery funnel");

  const leads = await prisma.discoveredCompany.count();
  const promoted = await prisma.discoveredCompany.count({
    where: { promotedAt: { not: null } },
  });
  const rejected = await prisma.discoveredCompany.count({
    where: { rejectedAt: { not: null } },
  });
  const withAts = await prisma.discoveredCompany.count({
    where: { detectedAts: { not: null } },
  });

  row("leads discovered", leads);
  row("  with an ATS detected", withAts);
  row("  promoted to a board", promoted);
  row("  rejected", rejected);
  row("  awaiting a decision", leads - promoted - rejected);

  /*
   * This is the number the whole crawler effort exists to move. A funnel
   * that discovers companies but never promotes them is a funnel that
   * produces no opportunities.
   */
  if (leads > 0 && promoted === 0) {
    flag("high", "Companies are being discovered but none has ever been promoted to a board.");
  }
  if (leads === 0) {
    flag(
      "medium",
      "No companies have been discovered yet — automatic discovery is not yet contributing.",
    );
  }
}

async function main() {
  console.log("\x1b[1mJ*B Finder — catalogue reconciliation\x1b[0m");
  console.log(new Date().toISOString());

  const { total, india } = await catalogueShape();
  await sources();
  await boards();
  await freshnessAndLifecycle();
  await provenance();
  await discovery();

  heading("9. Discrepancies");
  if (problems.length === 0) {
    console.log("  Nothing to reconcile.");
  } else {
    const order = { high: 0, medium: 1, low: 2 };
    problems.sort((a, b) => order[a.severity] - order[b.severity]);
    for (const p of problems) {
      const tag =
        p.severity === "high" ? "\x1b[31mHIGH\x1b[0m" : p.severity === "medium" ? "MED " : "LOW ";
      console.log(`  ${tag}  ${p.text}`);
    }
  }

  heading("Baseline");
  console.log(`  ${total} opportunities, ${india} in India, ${problems.length} discrepanc(ies).`);
}

void main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().then(() => process.exit()));
