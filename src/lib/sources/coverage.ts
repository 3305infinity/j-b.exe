import { SOURCE_BLOCKERS } from "@/lib/sources/blockers";
import { SOURCE_CATALOG, type SourceMeta } from "@/lib/sources/catalog";

/**
 * What each source is actually doing for this catalog, in public.
 *
 * ## Why this is a product surface and not just an admin screen
 *
 * A job aggregator's most tempting lie is a logo wall. Listing LinkedIn,
 * Naukri and Internshala as "sources" when none of them are integrated
 * costs nothing to write and tells the reader something false about how
 * complete their search was. The honest version is harder and more useful:
 * name every source, say which state it is in, and say what is blocking the
 * ones that are blocked.
 *
 * So a source is only ever `live` because listings from it are in the
 * database right now — never because a connector exists for it, and never
 * because it is in a list somewhere.
 *
 * ## The five states
 *
 *  - `live` — currently persisting listings. Counted from rows.
 *  - `partial` — implemented, but not producing today: no board registered,
 *    nothing in the catalog, or its last run failed after its last success.
 *  - `discovery` — finds *boards and links* rather than listings. Reporting
 *    these as live would inflate the count with sources that never produced
 *    a job.
 *  - `awaiting-authorization` — a real source we cannot use without
 *    permission we do not have: a partner programme, a commercial licence,
 *    or an account whose terms forbid automated access. Not a to-do item.
 *  - `not-implemented` — nothing is blocking it except the work.
 *
 * The line between the last two matters. "Not implemented" invites someone
 * to go and build it; for Naukri or LinkedIn that would mean breaking their
 * terms, so those say `awaiting-authorization` instead, and the reason is
 * shown verbatim from the catalog rather than paraphrased.
 */

export type CoverageStatus =
  | "live"
  | "partial"
  | "discovery"
  | "configuration-required"
  | "partnership-required"
  | "blocked"
  | "not-implemented";

export const COVERAGE_LABEL: Record<CoverageStatus, string> = {
  live: "Live",
  partial: "Partially working",
  discovery: "Discovery only",
  "configuration-required": "Needs configuration",
  "partnership-required": "Needs permission",
  blocked: "No permitted route",
  "not-implemented": "Not implemented",
};

export const COVERAGE_MEANING: Record<CoverageStatus, string> = {
  live: "Listings from this source are in the catalog right now.",
  partial:
    "The connector works, but this source is not producing listings at the moment.",
  discovery:
    "Used to find employers' job boards, not to publish listings of its own.",
  "configuration-required":
    "The code is written and compliant. It needs credentials, which the operator of this deployment can obtain.",
  "partnership-required":
    "A real access path exists, but using it needs the owner's permission — a partner programme, a licence, or an answer to a written request.",
  blocked:
    "No permitted way in was found: robots.txt, the terms, or both rule it out. Not a to-do item.",
  "not-implemented": "No connector has been written for this source yet.",
};

/**
 * Every source that cannot currently reach `live` must say why.
 *
 * This runs at import time so that adding a source to the catalog without
 * classifying it fails the build rather than quietly defaulting to the
 * flattering answer. It is the same guarantee the two old sets gave,
 * stated once over the richer table.
 */
{
  const needsBlocker = SOURCE_CATALOG.filter(
    (s) => s.kind === "PLACEHOLDER" || s.kind === "AUTHENTICATED_API",
  );
  const unclassified = needsBlocker.filter((s) => !SOURCE_BLOCKERS[s.id]);
  if (unclassified.length > 0) {
    throw new Error(
      "Sources with no entry in blockers.ts: " +
        unclassified.map((s) => s.id).join(", "),
    );
  }
}

/** What is counted from the database for one source. */
export interface SourceActivity {
  boardsRegistered: number;
  /** Listings in the catalog attributed to this source. Counted, not estimated. */
  listingsLive: number;
  lastSuccessfulSyncAt: string | null;
  lastFailureAt: string | null;
  /**
   * Whether this source's required credentials are present.
   *
   * Resolved on the server and passed in rather than read from
   * `process.env` here, because this module is imported by the browser
   * bundle and must not reach for secrets — even to test their presence.
   * `null` means the source needs none.
   */
  credentialsPresent?: boolean | null;
}

export function coverageStatus(
  meta: SourceMeta,
  activity: SourceActivity,
): CoverageStatus {
  const blocker = SOURCE_BLOCKERS[meta.id];

  /*
   * A source whose code exists but whose key is missing is reported as
   * needing configuration, whatever else it is. This is the distinction
   * the old flat "awaiting authorization" set erased: SerpApi needs a free
   * key from the operator, Naukri needs a commercial licence, and reading
   * the same label against both told nobody which one they could fix.
   */
  if (blocker?.status === "configuration-required") {
    if (activity.credentialsPresent !== true) return "configuration-required";
    // Configured: fall through and judge it on what it actually produced.
  } else if (blocker) {
    return blocker.status;
  }

  // Discovery sources produce boards, not listings. They would otherwise
  // sit permanently in `partial` and read as broken, which they are not.
  if (meta.group === "discovery") return "discovery";

  // The only route to `live` is rows in the database. A connector that
  // exists, is enabled and has never persisted anything is not live.
  if (activity.listingsLive > 0) {
    const failedSinceSuccess =
      activity.lastFailureAt !== null &&
      (activity.lastSuccessfulSyncAt === null ||
        activity.lastFailureAt > activity.lastSuccessfulSyncAt);

    if (failedSinceSuccess || activity.boardsRegistered === 0) return "partial";
    return "live";
  }

  return "partial";
}

/** Display order: what works, then what nearly works, then what is blocked. */
export const COVERAGE_ORDER: CoverageStatus[] = [
  "live",
  "partial",
  "discovery",
  "configuration-required",
  "partnership-required",
  "blocked",
  "not-implemented",
];
