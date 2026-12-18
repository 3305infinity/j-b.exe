import "server-only";

import type { PrismaClient, VoteValue } from "@prisma/client";

import { getPrisma } from "@/server/db";
import type { ViewerIdentity } from "@/server/engagement/store";

/**
 * Reading engagement for a page of cards.
 *
 * One query for every listing on the page, never one per listing. A list
 * endpoint returns up to 50 cards and the homepage renders four sections at
 * once; a per-card count would be 200 round trips against a pooler that
 * allows fifteen connections for the whole project.
 */

export interface EngagementCounts {
  views: number;
  up: number;
  down: number;
  applyClicks: number;
  confirmedApplications: number;
  /** This viewer's vote, when a viewer was supplied. Never another's. */
  myVote: VoteValue | null;
}

export const EMPTY_COUNTS: EngagementCounts = {
  views: 0,
  up: 0,
  down: 0,
  applyClicks: 0,
  confirmedApplications: 0,
  myVote: null,
};

/**
 * Engagement for many listings at once.
 *
 * Listings with no engagement row simply have no entry — the caller fills in
 * `EMPTY_COUNTS`. A missing row means nobody has interacted yet, which is a
 * real and common state and is shown as zero rather than hidden.
 */
export async function countsFor(
  opportunityIds: readonly string[],
  viewer: ViewerIdentity | null,
  db: PrismaClient = getPrisma(),
): Promise<Map<string, EngagementCounts>> {
  const out = new Map<string, EngagementCounts>();
  if (opportunityIds.length === 0) return out;

  const ids = [...new Set(opportunityIds)];

  const rows = await db.opportunityEngagement.findMany({
    where: { opportunityId: { in: ids } },
    select: {
      opportunityId: true,
      views: true,
      upvotes: true,
      downvotes: true,
      applyClicks: true,
      confirmedApplications: true,
    },
  });

  for (const r of rows) {
    out.set(r.opportunityId, {
      views: r.views,
      up: r.upvotes,
      down: r.downvotes,
      applyClicks: r.applyClicks,
      confirmedApplications: r.confirmedApplications,
      myVote: null,
    });
  }

  if (viewer) {
    const who =
      viewer.kind === "user" ? { userId: viewer.userId } : { anonId: viewer.anonId };
    const mine = await db.opportunityVote.findMany({
      where: { opportunityId: { in: ids }, ...who },
      select: { opportunityId: true, value: true },
    });
    for (const v of mine) {
      const entry = out.get(v.opportunityId) ?? { ...EMPTY_COUNTS };
      entry.myVote = v.value;
      out.set(v.opportunityId, entry);
    }
  }

  return out;
}

/**
 * Re-exported so server code has one import for engagement display helpers.
 * The implementation lives in `lib/format-count.ts` because client
 * components render these counts and cannot import a `server-only` module.
 */
export { formatCount } from "@/lib/format-count";
