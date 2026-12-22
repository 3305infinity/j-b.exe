import { SOURCE_BLOCKERS } from "@/lib/sources/blockers";
import { SOURCE_CATALOG } from "@/lib/sources/catalog";
import {
  coverageStatus,
  type CoverageStatus,
} from "@/lib/sources/coverage";
import { getPrisma } from "@/server/db";
import { publicJson } from "@/server/http/cache";
import {
  credentialsPresent,
  missingCredentials,
} from "@/server/sources/credentials";

export const dynamic = "force-dynamic";

/**
 * Public source coverage.
 *
 * The same facts the admin health endpoint reports, minus the operational
 * detail nobody outside the project needs (error strings, queue depths,
 * run timings) and plus the one thing a reader actually wants: for each
 * source, is it working, and if not, what is stopping it.
 *
 * Every number here is counted from a row at request time. Nothing is
 * cached from a previous run, estimated, or rounded up — a source that has
 * never produced a listing reports zero and is not called live.
 */

interface SourceReport {
  id: string;
  label: string;
  status: CoverageStatus;
  group: string;
  /** Listings currently in the catalog from this source. */
  listings: number;
  /** Employer boards registered against it. Zero for whole-platform feeds. */
  boards: number;
  lastSuccessfulSyncAt: string | null;
  /** What is needed to make this source work. Verbatim from the catalog. */
  accessRequirement: string | null;
  /** Terms-of-service posture. Always stated. */
  complianceNote: string;
  docsUrl?: string;
}

export async function GET() {
  const db = getPrisma();

  const [rows, boardCounts, listingCounts] = await Promise.all([
    db.source.findMany({
      select: {
        id: true,
        lastSuccessfulSyncAt: true,
        lastFailureAt: true,
        accessRequirement: true,
      },
    }),
    db.sourceBoard.groupBy({
      by: ["sourceId"],
      _count: true,
      where: { enabled: true },
    }),
    /*
     * Counts only listings a reader could actually find.
     *
     * A source whose every listing has closed is not currently covering
     * anything, and counting its history here would make the page claim
     * coverage that a search would not reproduce.
     */
    db.opportunitySource.groupBy({
      by: ["sourceId"],
      _count: true,
      where: {
        opportunity: { lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] as never[] } },
      },
    }),
  ]);

  const byId = new Map(rows.map((r) => [r.id, r]));
  const boards = new Map(boardCounts.map((b) => [b.sourceId, b._count]));
  const listings = new Map(listingCounts.map((c) => [c.sourceId, c._count]));

  const sources: SourceReport[] = SOURCE_CATALOG.map((meta) => {
    const row = byId.get(meta.id);

    const activity = {
      boardsRegistered: boards.get(meta.id) ?? 0,
      listingsLive: listings.get(meta.id) ?? 0,
      lastSuccessfulSyncAt: row?.lastSuccessfulSyncAt?.toISOString() ?? null,
      lastFailureAt: row?.lastFailureAt?.toISOString() ?? null,
      credentialsPresent: credentialsPresent(meta.id),
    };

    const blocker = SOURCE_BLOCKERS[meta.id];

    return {
      id: meta.id,
      label: meta.label,
      status: coverageStatus(meta, activity),
      group: meta.group,
      listings: activity.listingsLive,
      boards: activity.boardsRegistered,
      lastSuccessfulSyncAt: activity.lastSuccessfulSyncAt,
      // The database copy wins when it exists: an operator can update a
      // requirement without a deploy.
      accessRequirement: row?.accessRequirement ?? meta.accessRequirement,
      complianceNote: meta.complianceNote,
      docsUrl: meta.docsUrl,
      /*
       * Why this source is not live, in a form a reader can act on. Only
       * the *names* of missing variables are sent — never their values,
       * and never the values of the ones that are set.
       */
      blocker: blocker
        ? {
            reason: blocker.reason,
            implemented: blocker.implemented,
            nextAction: blocker.nextAction,
            alternativeRoute: blocker.alternativeRoute ?? null,
            checkedOn: blocker.checkedOn,
            requiredEnv: blocker.requiredEnv ?? [],
            missingEnv: missingCredentials(meta.id),
          }
        : null,
    };
  });

  const totalListings = await db.opportunity.count({
    where: { lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] as never[] } },
  });

  /*
   * Public: the source catalogue, its coverage status and a total count.
   * No session, no cookie, no per-reader branch — the same bytes for
   * everyone. `credentialsPresent` reports only whether a variable is
   * set, never its value, so nothing secret is cacheable here either.
   *
   * Thirty minutes rather than the five-minute default: this changes when
   * a source is added or a board's health flips, not continuously.
   */
  return publicJson(
    {
      generatedAt: new Date().toISOString(),
      totalListings,
      sources,
    },
    { sMaxAge: 1800, staleWhileRevalidate: 3600 },
  );
}
