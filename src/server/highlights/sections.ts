import "server-only";

import type { OpportunityType, Prisma, PrismaClient } from "@prisma/client";

import { getPrisma } from "@/server/db";
import { countsFor, EMPTY_COUNTS, type EngagementCounts } from "@/server/engagement/counts";
import type { ViewerIdentity } from "@/server/engagement/store";
import { scoreInputsFor } from "@/server/highlights/gather";
import {
  FEATURED_THRESHOLD,
  HACKATHON_TYPES,
  RECENT_DAYS,
  scoreListing,
} from "@/server/highlights/score";
import { trendingScore, windowStart } from "@/server/highlights/trending";
import type { HighlightLabel, ScoreResult } from "@/server/highlights/types";

/**
 * The four highlight sections, built from the catalogue.
 *
 * ## Deduplication is a first-class rule, not a tidy-up
 *
 * The brief asks that the same card not appear in several sections, and the
 * reason is that it makes the page look longer than it is: four sections
 * showing the same six listings is one section wearing four hats. So the
 * sections are built **in priority order** against a shared `taken` set, and
 * each one only ever sees listings the earlier ones did not use.
 *
 * Order matters and is deliberate: Featured first because it is the
 * strongest editorial claim, then Trending because it is the most
 * time-sensitive, then Recently Added which is the widest net and therefore
 * the best place to absorb what is left.
 *
 * ## Caching
 *
 * Rankings are public and identical for every reader, so the expensive part
 * — scoring the candidate pool — is cached process-wide for a short TTL.
 * Per-viewer data (which way *you* voted) is never cached; it is joined on
 * afterwards from `countsFor`, which is why the cache key has no user in it.
 */

export interface HighlightItem {
  opportunityId: string;
  score: number;
  labels: HighlightLabel[];
  /** Factor-by-factor justification, for the admin screen and tests. */
  reasons: ScoreResult["reasons"];
  engagement: EngagementCounts;
}

export interface HighlightSection {
  id: "featured-hackathons" | "high-value-internships" | "trending" | "recently-added";
  title: string;
  /** The rule that produced this shelf, in plain words, shown in the UI. */
  because: string;
  items: HighlightItem[];
  href: string;
}

/** How many listings each section shows. */
const SECTION_SIZE = 6;

/**
 * How many listings the scorer considers, per family.
 *
 * ## Why this is not one pool
 *
 * It was, and it was wrong. A single "300 newest open listings" pool is
 * swamped by whichever type the ingestion pipeline produces most of: against
 * the live catalogue that window held 297 jobs and **one** hackathon, out of
 * 143 open hackathons in the database. "Featured hackathons & competitions"
 * could therefore almost never fill, not because the catalogue lacked
 * hackathons but because jobs out-posted them.
 *
 * So each shelf draws from its own window. The families overlap (a listing
 * can be in both the internship pool and the general one) and the ids are
 * deduplicated before scoring, so nothing is scored twice.
 */
const POOL = {
  /** Hackathons and competitions. Comfortably above the current 143. */
  hackathon: 250,
  /** Internships, for the high-value shelf. */
  internship: 300,
  /** Anything catalogued inside the recency window. */
  recent: 300,
  /** Listings touched inside the trending window, however old they are. */
  trending: 200,
} as const;

/** Public ranking cache. Short, because "recently added" must stay true. */
const CACHE_TTL_MS = 2 * 60 * 1000;

/**
 * How long a stale ranking may still be served while a fresh one is built.
 *
 * Measured against the live catalogue, a cold build is ~5 s: three pool
 * queries plus scoring a ~730-listing pool over a remote pooler. With a
 * plain TTL that cost lands on whichever visitor happens to arrive first
 * after each expiry. Serving the slightly-stale ranking to that visitor and
 * refreshing behind them means nobody waits for a rebuild except the very
 * first caller after a cold start.
 *
 * Capped rather than unlimited so a database that has been failing for an
 * hour cannot keep a stale homepage alive indefinitely — past this, callers
 * wait for real data or get the error.
 */
const STALE_GRACE_MS = 10 * 60 * 1000;

let cache: { key: string; at: number; value: RankedSections } | null = null;

/** In-flight rebuild, so a burst of misses triggers one build, not twenty. */
let inFlight: Promise<RankedSections> | null = null;

type RankedSections = {
  id: HighlightSection["id"];
  title: string;
  because: string;
  href: string;
  items: Omit<HighlightItem, "engagement">[];
}[];

/** Drop the cached ranking. Called when engagement or status changes. */
export function invalidateHighlights(): void {
  cache = null;
}

/**
 * Rank everything, without per-viewer data. Cached, stale-while-revalidate.
 *
 * Split from `getHighlightSections` precisely so the cache can hold the part
 * that is the same for everybody.
 */
async function rankAll(db: PrismaClient, now: Date): Promise<RankedSections> {
  const key = "v1";
  const age = cache && cache.key === key ? now.getTime() - cache.at : Infinity;

  if (age < CACHE_TTL_MS) return cache!.value;

  const build = () => {
    if (!inFlight) {
      inFlight = buildRanking(db, new Date())
        .then((value) => {
          cache = { key, at: Date.now(), value };
          return value;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    return inFlight;
  };

  if (age < STALE_GRACE_MS) {
    /*
     * Stale but usable. Kick off the rebuild and answer now. The rejection
     * is swallowed deliberately: this promise has no caller to receive it,
     * and an unhandled rejection here would take the process down over a
     * transient database blip. The next request retries.
     */
    void build().catch(() => {});
    return cache!.value;
  }

  return build();
}

/** The actual ranking work. Everything here is uncached. */
async function buildRanking(db: PrismaClient, now: Date): Promise<RankedSections> {

  /*
   * The candidate pools: open, published listings, most recently catalogued
   * first. Closed, expired and unpublished rows never enter *these*, so they
   * cannot reach a section however well they would have scored.
   *
   * The trending pool below is the exception — it is keyed on engagement, so
   * it can surface a listing that has since closed. For those rows
   * `exclusionFor` in `score.ts` is the only filter, and it is load-bearing:
   * excluded rows are dropped before any shelf is built.
   */
  const open = (): Prisma.OpportunityWhereInput => ({
    publication: "PUBLISHED",
    lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] },
    OR: [{ deadline: null }, { deadline: { gt: now } }],
  });

  const window = (
    take: number,
    extra?: Prisma.OpportunityWhereInput,
  ) =>
    db.opportunity.findMany({
      where: { ...open(), ...extra },
      select: { id: true },
      orderBy: { createdAt: "desc" },
      take,
    });

  const since = windowStart(now);
  const recentCutoff = new Date(now.getTime() - RECENT_DAYS * 86_400_000);

  /*
   * Trending draws its candidates from engagement, not from recency.
   *
   * This started as a performance change and turned out to be a correctness
   * one. When trending was computed over "the newest N listings", a listing
   * catalogued three weeks ago that suddenly started getting opened and
   * applied to could not trend at all — it was not in the window. Momentum
   * is a property of the engagement, so the engagement is what is queried:
   * anything touched inside the trending window becomes a candidate,
   * whatever its age. Its score then still decays by age in `trending.ts`,
   * which is what stops this from becoming an all-time popularity list.
   */
  const [
    hackathonPool,
    internshipPool,
    recentPool,
    recentViews,
    recentVotes,
    recentApps,
  ] = await Promise.all([
    window(POOL.hackathon, { type: { in: HACKATHON_TYPES as OpportunityType[] } }),
    window(POOL.internship, { type: "INTERNSHIP" }),
    window(POOL.recent, { createdAt: { gte: recentCutoff } }),
    /*
     * Ordered by count so the cap keeps the most-engaged rows rather than
     * an arbitrary slice — if more than `POOL.trending` listings saw
     * activity in the window, the ones dropped are the quietest, which are
     * the ones that would not have trended anyway.
     */
    db.opportunityViewEvent.groupBy({
      by: ["opportunityId"],
      where: { createdAt: { gte: since } },
      _count: true,
      orderBy: { _count: { opportunityId: "desc" } },
      take: POOL.trending,
    }),
    db.opportunityVote.groupBy({
      by: ["opportunityId", "value"],
      where: { updatedAt: { gte: since } },
      _count: true,
      orderBy: { _count: { opportunityId: "desc" } },
      take: POOL.trending,
    }),
    db.application.groupBy({
      by: ["opportunityId"],
      where: { appliedAt: { gte: since } },
      _count: true,
      orderBy: { _count: { opportunityId: "desc" } },
      take: POOL.trending,
    }),
  ]);

  const engagedIds = [
    ...new Set([
      ...recentViews.map((r) => r.opportunityId),
      ...recentVotes.map((r) => r.opportunityId),
      ...recentApps.map((r) => r.opportunityId),
    ]),
  ];

  const ids = [
    ...new Set([
      ...hackathonPool.map((c) => c.id),
      ...internshipPool.map((c) => c.id),
      ...recentPool.map((c) => c.id),
      ...engagedIds,
    ]),
  ];
  const inputs = await scoreInputsFor(ids, db, now);

  // Administrator overrides, which take precedence over the scorer.
  const overrides = await db.opportunityHighlight.findMany({
    where: { opportunityId: { in: ids } },
    select: {
      opportunityId: true,
      manualScore: true,
      manualFeatured: true,
      suppressedLabels: true,
    },
  });
  const overrideBy = new Map(overrides.map((o) => [o.opportunityId, o]));

  const scored = inputs
    .map((input) => {
      const result = scoreListing(input, now);
      if (!result) return null;

      const override = overrideBy.get(input.id);
      let score = result.score;
      let labels = result.labels;

      if (override) {
        if (override.suppressedLabels.length > 0) {
          const dropped = new Set(override.suppressedLabels);
          labels = labels.filter((l) => !dropped.has(l));
        }
        if (override.manualScore !== null) score = override.manualScore;
        if (override.manualFeatured === false) score = 0;
        if (override.manualFeatured === true) score = Math.max(score, 100);
      }

      return { input, result, score, labels, excluded: result.excluded };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null && x.excluded === null);

  const byId = new Map(scored.map((s) => [s.input.id, s]));

  const viewsBy = new Map(recentViews.map((r) => [r.opportunityId, r._count]));
  const appsBy = new Map(recentApps.map((r) => [r.opportunityId, r._count]));
  const netVotesBy = new Map<string, number>();
  for (const r of recentVotes) {
    const delta = r.value === "UP" ? r._count : -r._count;
    netVotesBy.set(r.opportunityId, (netVotesBy.get(r.opportunityId) ?? 0) + delta);
  }

  const taken = new Set<string>();
  const sections: RankedSections = [];

  const pick = (
    id: HighlightSection["id"],
    title: string,
    because: string,
    href: string,
    pool: { id: string; rank: number; labels: HighlightLabel[] }[],
  ) => {
    const items = pool
      .filter((p) => !taken.has(p.id))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, SECTION_SIZE)
      .map((p) => {
        taken.add(p.id);
        const s = byId.get(p.id)!;
        return {
          opportunityId: p.id,
          score: Math.round(s.score),
          labels: p.labels,
          reasons: s.result.reasons,
        };
      });
    // An empty shelf implies the catalogue has none, which is usually false
    // and always misleading. Dropped rather than rendered.
    if (items.length > 0) sections.push({ id, title, because, href, items });
  };

  /*
   * 1. Trending hackathons and competitions.
   *
   * The heading says "Trending" and the selection is still the quality
   * score — these are the hackathons we rank highest right now, not the
   * ones with the most clicks. The sentence below therefore says exactly
   * what the ranking reads, so the shelf cannot be taken as a popularity
   * chart. The separate engagement-driven shelf is `trending`, which is
   * computed from views, votes and applications and is a different claim;
   * see `trending.ts`.
   */
  pick(
    "featured-hackathons",
    "Trending hackathons & competitions",
    `The open hackathons and competitions we rank highest right now — scored out of 100 on organiser corroboration, an explicitly stated prize, registration still being open, and how completely the listing describes itself, with ${FEATURED_THRESHOLD} the bar to appear here. This is our ranking, not a count of clicks.`,
    "/explore?types=HACKATHON,BUILDATHON,COMPETITION",
    scored
      .filter((s) => HACKATHON_TYPES.includes(s.input.type) && s.score >= FEATURED_THRESHOLD)
      .map((s) => ({ id: s.input.id, rank: s.score, labels: s.labels })),
  );

  /* 2. High-value internships and fresher hiring. */
  pick(
    "high-value-internships",
    "High-value internships & fresher hiring",
    `Recently added internship and graduate roles scoring at least ${FEATURED_THRESHOLD}/100 on employer corroboration, explicitly stated compensation, clear eligibility and a checked application link.`,
    "/explore?types=INTERNSHIP",
    scored
      .filter((s) => s.input.type === "INTERNSHIP" && s.score >= FEATURED_THRESHOLD)
      .map((s) => ({ id: s.input.id, rank: s.score, labels: s.labels })),
  );

  /* 3. Trending — engagement rate, never the quality score. */
  const trending = scored
    .map((s) => {
      const ageHours = (now.getTime() - s.input.createdAt.getTime()) / 3_600_000;
      const rank = trendingScore({
        recentViews: viewsBy.get(s.input.id) ?? 0,
        recentNetVotes: netVotesBy.get(s.input.id) ?? 0,
        recentApplications: appsBy.get(s.input.id) ?? 0,
        ageHours,
      });
      return { id: s.input.id, rank, labels: [...s.labels, "trending" as const] };
    })
    // Zero means nobody engaged. Such a listing must never trend.
    .filter((t) => t.rank > 0);

  pick(
    "trending",
    "Trending now",
    "Listings people are actually opening, voting on and applying to in the last 72 hours, divided by age — so momentum counts, not a large historical view count.",
    "/explore?sort=relevance",
    trending,
  );

  /* 4. Recently added — the widest net, and the last to pick. */
  pick(
    "recently-added",
    "Recently added",
    `Everything that entered the catalogue in the last ${RECENT_DAYS} days, newest first.`,
    "/explore?sort=newest",
    scored
      .filter((s) => s.input.createdAt.getTime() >= recentCutoff.getTime())
      .map((s) => ({
        id: s.input.id,
        rank: s.input.createdAt.getTime(),
        labels: s.labels,
      })),
  );

  // Caching is the caller's business — see `rankAll`.
  return sections;
}

/**
 * The highlight sections, with this viewer's own vote joined on.
 *
 * The viewer argument never reaches the cache: it only decides which
 * `myVote` values are attached to the already-ranked result.
 */
export async function getHighlightSections(
  viewer: ViewerIdentity | null,
  db: PrismaClient = getPrisma(),
  now = new Date(),
): Promise<HighlightSection[]> {
  const ranked = await rankAll(db, now);

  const ids = ranked.flatMap((s) => s.items.map((i) => i.opportunityId));
  const counts = await countsFor(ids, viewer, db);

  return ranked.map((s) => ({
    ...s,
    items: s.items.map((i) => ({
      ...i,
      engagement: counts.get(i.opportunityId) ?? { ...EMPTY_COUNTS },
    })),
  }));
}
