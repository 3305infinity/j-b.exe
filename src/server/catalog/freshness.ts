import type { CatalogJob } from "@/server/catalog/types";

/**
 * How much a listing can still be trusted.
 *
 * Job boards rot. A posting filled three weeks ago looks identical to one
 * posted this morning unless something says otherwise, and the cost of that
 * silence lands entirely on the applicant — they write a cover letter for a
 * role that closed.
 *
 * So this is stated rather than implied. Four dates, each meaning something
 * different, and a state derived from them:
 *
 *   firstSeenAt     when we first discovered it
 *   lastSeenAt      when it last appeared in its source's feed
 *   lastVerifiedAt  when we last confirmed it is still live there
 *   contentUpdatedAt when its description last actually changed
 *
 * What this deliberately does **not** claim: that the application link has
 * been tested. Nothing fetches employer URLs on render — that would hammer
 * their servers on every page view. What we know is whether the posting is
 * still being published by its source, which is a weaker and more honest
 * claim, and the wording says so.
 */

export type FreshnessState = "fresh" | "aging" | "stale" | "closed";

export interface Freshness {
  state: FreshnessState;
  /** One line, shown as-is. */
  label: string;
  /** Longer explanation for a tooltip or detail panel. */
  detail: string;
  daysSinceVerified: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastVerifiedAt: string;
  contentUpdatedAt: string;
  /**
   * Whether the posting is still appearing at its source. Not a claim about
   * the application URL itself — see the note above.
   */
  stillListedAtSource: boolean;
}

/** Confirmed within three days: as current as this system gets. */
const FRESH_DAYS = 3;
/** Beyond two weeks without a confirmation, say so plainly. */
const STALE_DAYS = 14;

function daysSince(iso: string): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return Number.POSITIVE_INFINITY;
  return Math.floor((Date.now() - ms) / 86_400_000);
}

function ago(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  const weeks = Math.round(days / 7);
  return weeks === 1 ? "a week ago" : `${weeks} weeks ago`;
}

export function freshnessOf(job: CatalogJob): Freshness {
  // The earliest any source reported it. Falls back to when we created the
  // row, which is the same thing for a single-source listing.
  const firstSeenAt =
    job.sources
      .map((s) => s.firstSeenAt)
      .sort()
      .at(0) ?? job.createdAt;

  const days = daysSince(job.lastVerifiedAt);
  const closed = job.lifecycle === "CLOSED" || job.lifecycle === "EXPIRED";

  const base = {
    daysSinceVerified: Number.isFinite(days) ? days : 0,
    firstSeenAt,
    lastSeenAt: job.lastSeenAt,
    lastVerifiedAt: job.lastVerifiedAt,
    contentUpdatedAt: job.updatedAt,
    stillListedAtSource: !closed,
  };

  if (closed) {
    return {
      ...base,
      state: "closed",
      label: "No longer listed",
      detail:
        "This posting stopped appearing at its source, which usually means it was filled or withdrawn. The link may still open, but the role is probably gone.",
    };
  }

  if (days <= FRESH_DAYS) {
    return {
      ...base,
      state: "fresh",
      label: `Confirmed ${ago(days)}`,
      detail: `We last saw this at its source ${ago(days)}.`,
    };
  }

  if (days <= STALE_DAYS) {
    return {
      ...base,
      state: "aging",
      label: `Last confirmed ${ago(days)}`,
      detail: `We last saw this at its source ${ago(days)}. It is probably still open, but we have not re-checked since.`,
    };
  }

  return {
    ...base,
    state: "stale",
    label: `Not confirmed in ${ago(days)}`,
    detail: `We have not seen this at its source since ${ago(days)}. It may have closed. Check the original posting before spending time on it.`,
  };
}
