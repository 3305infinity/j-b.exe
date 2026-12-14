import { NextResponse } from "next/server";

import { requireAdmin } from "@/server/session";
import { SOURCE_CATALOG } from "@/lib/sources/catalog";
import { EXTRACTION_VERSION } from "@/server/intelligence/extract";
import { getPrisma } from "@/server/db";
import { getFailedJobs, getQueueHealth, isQueueEnabled } from "@/server/queue";

export const dynamic = "force-dynamic";

/**
 * Operational truth for every registered source.
 *
 * The question this exists to answer is "is this source actually working?",
 * and before it existed that question was genuinely hard. The admin stats
 * endpoint showed `health: HEALTHY` for five sources that had never fetched
 * a single listing, because a run with no boards reported SUCCESS. Nothing
 * surfaced the counts that would have given it away.
 *
 * So each source reports:
 *
 *   - whether any board is registered at all
 *   - the outcome of its last run, using the five distinct states
 *   - when it last succeeded and when it last failed, separately
 *   - fetched / created / updated / closed from the last finished run
 *   - how many of its listings are still waiting on extraction
 *
 * Nothing here is inferred. Every number is counted from a row.
 */

/** Listings whose intelligence is missing, outdated, or built from stale text. */
const PENDING_EXTRACTION_SQL = `
  SELECT os."sourceId" AS source, count(*)::int AS pending
  FROM "Opportunity" o
  JOIN "OpportunitySource" os ON os."opportunityId" = o.id
  LEFT JOIN "JobIntelligence" ji ON ji."opportunityId" = o.id
  WHERE o.lifecycle::text IN ('NEW','ACTIVE','REOPENED')
    AND (
      ji.id IS NULL
      OR ji."extractionVersion" < $1
      OR ji."descriptionHash" IS DISTINCT FROM substring(
           encode(sha256(convert_to(coalesce(o."descriptionText", ''), 'UTF8')), 'hex')
           from 1 for 32)
    )
  GROUP BY 1
`;

export async function GET() {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const db = getPrisma();

  const [sources, boards, pendingRows, lastRuns] = await Promise.all([
    db.source.findMany({ orderBy: { id: "asc" } }),
    db.sourceBoard.groupBy({
      by: ["sourceId"],
      _count: true,
      where: { enabled: true },
    }),
    db.$queryRawUnsafe<{ source: string; pending: number }[]>(
      PENDING_EXTRACTION_SQL,
      EXTRACTION_VERSION,
    ),
    // The most recent *finished* run per source. A run still in flight has
    // no counts yet, and showing zeros for it would read as a dead source.
    db.syncRun.findMany({
      where: { status: { not: "RUNNING" } },
      orderBy: { startedAt: "desc" },
      take: 200,
    }),
  ]);

  const boardCount = new Map(boards.map((b) => [b.sourceId, b._count]));
  const pending = new Map(pendingRows.map((r) => [r.source, r.pending]));

  const lastRunBySource = new Map<string, (typeof lastRuns)[number]>();
  for (const run of lastRuns) {
    if (!lastRunBySource.has(run.sourceId)) lastRunBySource.set(run.sourceId, run);
  }

  const liveCounts = await db.opportunitySource.groupBy({
    by: ["sourceId"],
    _count: true,
  });
  const live = new Map(liveCounts.map((c) => [c.sourceId, c._count]));

  const meta = new Map(SOURCE_CATALOG.map((m) => [m.id, m]));

  const report = sources.map((source) => {
    const run = lastRunBySource.get(source.id);
    const registeredBoards = boardCount.get(source.id) ?? 0;

    /**
     * The headline state.
     *
     * Derived from what is actually true now, not only from the last run:
     * a source with no boards is UNCONFIGURED even if an old run once
     * succeeded, because it cannot fetch anything today.
     */
    const state =
      registeredBoards === 0
        ? "UNCONFIGURED"
        : (run?.status ?? "NEVER_RUN");

    return {
      id: source.id,
      label: source.label,
      kind: source.kind,
      implemented: meta.get(source.id)?.kind !== "PLACEHOLDER",
      enabled: source.enabled,

      state,
      health: source.health,
      consecutiveFailures: source.consecutiveFailures,

      boardsRegistered: registeredBoards,
      listingsLive: live.get(source.id) ?? 0,
      pendingExtraction: pending.get(source.id) ?? 0,

      lastSuccessfulSyncAt: source.lastSuccessfulSyncAt?.toISOString() ?? null,
      lastFailureAt: source.lastFailureAt?.toISOString() ?? null,
      lastError: source.lastError,

      lastRun: run
        ? {
            status: run.status,
            startedAt: run.startedAt.toISOString(),
            finishedAt: run.finishedAt?.toISOString() ?? null,
            durationMs: run.durationMs,
            boardsAttempted: run.boardsAttempted,
            boardsSucceeded: run.boardsSucceeded,
            fetched: run.itemsFetched,
            created: run.itemsCreated,
            updated: run.itemsUpdated,
            unchanged: run.itemsUnchanged,
            closed: run.itemsClosed,
            rejected: run.itemsRejected,
            duplicatesMerged: run.duplicatesMerged,
          }
        : null,

      /** Why it cannot work, for sources that are not implemented. */
      accessRequirement: source.accessRequirement,
    };
  });

  const inFlight = await db.syncRun.count({ where: { status: "RUNNING" } });

  /**
   * Runs that are still RUNNING well past any plausible duration.
   *
   * Distinct from `runsInFlight`: a run in flight is normal, a run in
   * flight for two hours means the process holding it is gone. Reported
   * separately because the two have opposite meanings for an operator.
   */
  const staleCutoff = new Date(Date.now() - 60 * 60 * 1000);
  const staleRuns = await db.syncRun.count({
    where: { status: "RUNNING", startedAt: { lt: staleCutoff } },
  });

  /**
   * Queue state.
   *
   * Null when REDIS_URL is unset, which is a real and supported mode —
   * ingestion runs fine from the CLI without a queue — so an absent queue
   * is reported as absent rather than as a failure.
   */
  let queues: Awaited<ReturnType<typeof getQueueHealth>> = null;
  let failedJobs: Awaited<ReturnType<typeof getFailedJobs>> = [];
  let queueError: string | null = null;

  try {
    queues = await getQueueHealth();
    failedJobs = await getFailedJobs(20);
  } catch (error) {
    // Redis being down must not take the health endpoint down with it —
    // that is precisely when an operator needs to read this page.
    queueError = error instanceof Error ? error.message : String(error);
  }

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    extractionVersion: EXTRACTION_VERSION,
    queues: {
      enabled: isQueueEnabled(),
      error: queueError,
      depths: queues,
      recentFailures: failedJobs,
    },
    summary: {
      staleRuns,
      registered: report.length,
      implemented: report.filter((s) => s.implemented).length,
      withBoards: report.filter((s) => s.boardsRegistered > 0).length,
      producingListings: report.filter((s) => s.listingsLive > 0).length,
      totalPendingExtraction: report.reduce(
        (sum, s) => sum + s.pendingExtraction,
        0,
      ),
      runsInFlight: inFlight,
    },
    sources: report,
  });
}
