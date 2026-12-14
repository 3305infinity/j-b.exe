import "server-only";

import type { PrismaClient } from "@prisma/client";

import { searchExplore } from "@/server/catalog/explore";
import { PrismaCatalogRepository } from "@/server/catalog/prisma-catalog";
import type { CatalogJob } from "@/server/catalog/types";
import { getPrisma } from "@/server/db";
import {
  recommend,
  type RecommendationReason,
} from "@/server/recommendations/engine";
import { loadProfile } from "@/server/recommendations/profile";
import type { EligibilityResult } from "@/server/intelligence/eligibility/engine";

/**
 * Everything one person currently has a relationship with, as **one list**.
 *
 * ## One row per opportunity, ever
 *
 * The obvious shape for this page is a rail per category: new matches, best
 * matches, closing soon, saved, applied. That shape puts the same listing in
 * four places — a saved internship closing on Friday that also matches your
 * branch is "saved", "closing soon" and "best match" at once — and the
 * reader cannot tell four rails of one job from four jobs.
 *
 * So every opportunity is assigned to exactly one bucket, by the priority in
 * `BUCKET_ORDER`, and the result is a single list. The buckets survive as
 * *labels and counts*, which is what makes them useful for filtering without
 * being a reason to render the same card twice.
 *
 * ## Dismissed is a filter, not a bucket
 *
 * "Not interested" removes a listing from the list entirely — including from
 * the alert jobs, which is the point of storing it server-side. It is
 * reachable on its own, so the decision is reversible, but it never appears
 * in the main list regardless of how well it matches.
 */

export type Bucket =
  | "APPLIED"
  | "SAVED"
  | "CLOSING_SOON"
  | "NEW_MATCH"
  | "BEST_MATCH"
  | "RECENTLY_VIEWED";

/**
 * Assignment priority, most specific first.
 *
 * Ordered by how much the user has *done*, not by how good the match is: a
 * listing someone applied to is theirs regardless of its score, whereas
 * "best match" is only ever an opinion of ours. The two computed buckets
 * come last so a deliberate action always wins.
 */
const BUCKET_ORDER: Bucket[] = [
  "APPLIED",
  "SAVED",
  "CLOSING_SOON",
  "NEW_MATCH",
  "BEST_MATCH",
  "RECENTLY_VIEWED",
];

export const BUCKET_LABELS: Record<Bucket, string> = {
  APPLIED: "Applied",
  SAVED: "Saved",
  CLOSING_SOON: "Closing soon",
  NEW_MATCH: "New match",
  BEST_MATCH: "Best match",
  RECENTLY_VIEWED: "Recently viewed",
};

/** The reason each bucket exists, shown in the UI above the list. */
export const BUCKET_BECAUSE: Record<Bucket, string> = {
  APPLIED: "You told us you applied or started an application.",
  SAVED: "You saved this.",
  CLOSING_SOON:
    "The employer stated a deadline inside the next two weeks. Listings with no stated deadline are not here.",
  NEW_MATCH:
    "Added to the catalogue since you last looked, and something in your profile lines up.",
  BEST_MATCH: "The most things from your profile line up with this one.",
  RECENTLY_VIEWED: "You opened this recently.",
};

export interface MyOpportunity {
  job: CatalogJob;
  bucket: Bucket;
  /** Concrete facts that lined up. Empty for purely behavioural buckets. */
  reasons: RecommendationReason[];
  eligibility: EligibilityResult | null;
  /** Present when the user has an application on this listing. */
  stage: string | null;
  saved: boolean;
  /** ISO timestamp of the last view, when there is one. */
  viewedAt: string | null;
  /** True while the listing is newer than the user's last visit. */
  isNew: boolean;
}

export interface MyOpportunitiesResult {
  items: MyOpportunity[];
  counts: Record<Bucket, number>;
  /** Listings excluded because the user fails a stated requirement. */
  excluded: { id: string; title: string; because: string }[];
  dismissedCount: number;
  /** True when there is nothing in the profile to match on. */
  profileIsEmpty: boolean;
}

/**
 * Candidates the ranker considers.
 *
 * Ranking itself is free — 400 jobs scored in 1ms, measured. The cost is
 * entirely in loading them: each listing carries its extracted
 * intelligence, which is the join the matcher cannot do without.
 *
 * Measured against the development database over the pooler, after the
 * description columns were dropped from list reads: 50 rows 2.3s, 200 rows
 * 5.1s, 400 rows 7.6s. 150 is the point where a fuller pool stops being
 * worth the wait, and the pool is already ordered newest-first, so what it
 * cuts is the oldest listings — which `NEW_MATCH` would never have picked
 * and `BEST_MATCH` ranks last anyway.
 *
 * Anything the user has actually acted on is fetched by id separately, so
 * this bound never truncates their saved or applied lists.
 */
const CANDIDATE_POOL = Number(process.env.MATCH_CANDIDATE_POOL ?? 150);
/** Days a listing counts as "new" when the user has no prior visit. */
const NEW_WINDOW_DAYS = 7;
/** A stated deadline inside this window makes a listing "closing soon". */
const CLOSING_WINDOW_DAYS = 14;

function daysFromNow(value: string | Date | null, now: Date): number | null {
  if (!value) return null;
  const at = typeof value === "string" ? Date.parse(value) : value.getTime();
  if (Number.isNaN(at)) return null;
  return (at - now.getTime()) / 86_400_000;
}

/**
 * Builds one person's list.
 *
 * Reads; never writes. The "new" watermark comes from the most recent
 * NEW_MATCH notification rather than from a last-seen column, so the list
 * agrees with what the alerts actually told them.
 */
export async function buildMyOpportunities(
  userId: string,
  options: { db?: PrismaClient; now?: Date; limit?: number } = {},
): Promise<MyOpportunitiesResult> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();
  const limit = options.limit ?? 100;

  const [profile, saved, applications, views, dismissed, lastDigest] =
    await Promise.all([
      loadProfile(userId, db),
      db.savedOpportunity.findMany({
        where: { userId },
        select: { opportunityId: true, createdAt: true },
      }),
      db.application.findMany({
        where: { userId },
        select: { opportunityId: true, stage: true, updatedAt: true },
      }),
      db.opportunityView.findMany({
        where: { userId },
        orderBy: { viewedAt: "desc" },
        take: 50,
        select: { opportunityId: true, viewedAt: true },
      }),
      db.dismissedOpportunity.findMany({
        where: { userId },
        select: { opportunityId: true },
      }),
      db.notification.findFirst({
        where: { userId, kind: { in: ["NEW_MATCH", "DIGEST"] } },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
    ]);

  const dismissedIds = new Set(dismissed.map((d) => d.opportunityId));
  const savedIds = new Set(saved.map((s) => s.opportunityId));
  const stageById = new Map(
    applications.map((a) => [a.opportunityId, a.stage as string]),
  );
  const viewedAtById = new Map(
    views.map((v) => [v.opportunityId, v.viewedAt.toISOString()]),
  );

  /*
   * What counts as "new".
   *
   * The last time we told this user about new matches, falling back to a
   * week. Using the notification rather than a page-visit timestamp keeps
   * the page and the emails telling the same story: if the digest said
   * three things were new, the page shows those three as new.
   */
  const newSince =
    lastDigest?.createdAt ??
    new Date(now.getTime() - NEW_WINDOW_DAYS * 86_400_000);

  /* --- the pool the ranker sees ---------------------------------------- */

  const pool = await searchExplore({ limit: CANDIDATE_POOL });

  /*
   * Everything the user has already acted on is fetched by id, because it
   * may well have fallen out of the first 400 rows of the catalogue — a job
   * saved two months ago almost certainly has. Without this, "Saved" would
   * quietly shrink to whatever happened to be recent.
   */
  const actedOn = [
    ...new Set([
      ...savedIds,
      ...stageById.keys(),
      ...viewedAtById.keys(),
    ]),
  ].filter((id) => !pool.items.some((job) => job.id === id));

  const extra =
    actedOn.length > 0
      ? await new PrismaCatalogRepository(db).getManyByIds(actedOn)
      : [];

  const byId = new Map<string, CatalogJob>();
  for (const job of [...(pool.items as CatalogJob[]), ...extra]) {
    byId.set(job.id, job);
  }

  /* --- rank what is left ------------------------------------------------ */

  const candidates = [...byId.values()].filter(
    (job) => !dismissedIds.has(job.id),
  );

  const ranked = profile
    ? recommend(candidates, profile)
    : { items: [], excluded: [], profileIsEmpty: true };

  const rankedById = new Map(ranked.items.map((r) => [r.job.id, r]));

  /* --- assign exactly one bucket each ----------------------------------- */

  const assigned = new Map<string, MyOpportunity>();

  function place(job: CatalogJob, bucket: Bucket) {
    if (assigned.has(job.id)) return;

    const rank = rankedById.get(job.id);
    const viewedAt = viewedAtById.get(job.id) ?? null;

    assigned.set(job.id, {
      job,
      bucket,
      reasons: rank?.reasons ?? [],
      eligibility: rank?.eligibility ?? null,
      stage: stageById.get(job.id) ?? null,
      saved: savedIds.has(job.id),
      viewedAt,
      // `createdAt` is when the listing entered *this* catalogue, which is
      // the only "new" that means anything to the reader. The employer's
      // own postedAt is often weeks earlier and is frequently absent.
      isNew: Date.parse(job.createdAt) > newSince.getTime(),
    });
  }

  for (const bucket of BUCKET_ORDER) {
    for (const job of candidates) {
      if (assigned.has(job.id)) continue;

      switch (bucket) {
        case "APPLIED":
          if (stageById.has(job.id)) place(job, bucket);
          break;

        case "SAVED":
          if (savedIds.has(job.id)) place(job, bucket);
          break;

        case "CLOSING_SOON": {
          // Only a deadline the employer actually stated, and only one
          // still in the future. A passed deadline is not "closing soon";
          // it is closed, and saying otherwise wastes an application.
          const days = daysFromNow(job.deadline, now);
          if (days !== null && days >= 0 && days <= CLOSING_WINDOW_DAYS) {
            place(job, bucket);
          }
          break;
        }

        case "NEW_MATCH": {
          if (!rankedById.has(job.id)) break;
          if (Date.parse(job.createdAt) > newSince.getTime()) {
            place(job, bucket);
          }
          break;
        }

        case "BEST_MATCH":
          if (rankedById.has(job.id)) place(job, bucket);
          break;

        case "RECENTLY_VIEWED":
          if (viewedAtById.has(job.id)) place(job, bucket);
          break;
      }
    }
  }

  /* --- order the single list -------------------------------------------- */

  const bucketRank = new Map(BUCKET_ORDER.map((b, i) => [b, i]));

  const items = [...assigned.values()].sort((a, b) => {
    const byBucket =
      (bucketRank.get(a.bucket) ?? 99) - (bucketRank.get(b.bucket) ?? 99);
    if (byBucket !== 0) return byBucket;

    // Within a bucket: a real deadline first, then the ranker's order.
    const aDays = daysFromNow(a.job.deadline, now);
    const bDays = daysFromNow(b.job.deadline, now);
    if (aDays !== null && bDays !== null && aDays !== bDays) {
      return aDays - bDays;
    }
    if (aDays !== null && bDays === null) return -1;
    if (aDays === null && bDays !== null) return 1;

    const aScore = rankedById.get(a.job.id)?.score ?? 0;
    const bScore = rankedById.get(b.job.id)?.score ?? 0;
    return bScore - aScore;
  });

  const counts = Object.fromEntries(
    BUCKET_ORDER.map((b) => [b, items.filter((i) => i.bucket === b).length]),
  ) as Record<Bucket, number>;

  return {
    items: items.slice(0, limit),
    counts,
    /*
     * Shown as a count with a "see why" affordance, never mixed into the
     * list. A listing the user is disqualified from is withheld, and the
     * honest thing is to say how many were withheld and on what stated
     * ground — not to bury them where they still look applyable.
     */
    excluded: ranked.excluded.slice(0, 20).map((e) => ({
      id: e.job.id,
      title: e.job.title,
      because: e.because,
    })),
    dismissedCount: dismissedIds.size,
    profileIsEmpty: ranked.profileIsEmpty,
  };
}
