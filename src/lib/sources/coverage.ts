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
  | "awaiting-authorization"
  | "not-implemented";

export const COVERAGE_LABEL: Record<CoverageStatus, string> = {
  live: "Live",
  partial: "Partially working",
  discovery: "Discovery only",
  "awaiting-authorization": "Awaiting authorization",
  "not-implemented": "Not implemented",
};

export const COVERAGE_MEANING: Record<CoverageStatus, string> = {
  live: "Listings from this source are in the catalog right now.",
  partial:
    "The connector works, but this source is not producing listings at the moment.",
  discovery:
    "Used to find employers' job boards, not to publish listings of its own.",
  "awaiting-authorization":
    "A real source we cannot legitimately use yet — it needs a partner programme, a commercial licence, or an account whose terms forbid automated access.",
  "not-implemented": "No connector has been written for this source yet.",
};

/**
 * Placeholders that are blocked on *permission*, not on effort.
 *
 * Kept as an explicit list rather than sniffed out of the prose in
 * `accessRequirement`, because the distinction is a judgement about terms
 * of service and should be written down as one. Everything here has been
 * read: each either has no public API and forbids automated collection in
 * its terms, requires a paid or partner licence, or serves listings only to
 * logged-in accounts.
 */
const AUTHORIZATION_BLOCKED = new Set([
  /*
   * Moved here from UNBUILT on 2026-12-11, after checking rather than
   * assuming. The earlier note said HiringCafe was merely unwritten; it
   * is not. Its robots.txt explicitly Allows /job/, /jobs/ and
   * /terms-and-conditions, and publishes six sitemaps — but the server
   * answers 403 to an honestly-identified client on those same allowed
   * paths, including the terms page itself. So the terms cannot be read,
   * and reaching the content would mean presenting as a browser, which
   * is working around a technical access control rather than honouring
   * a published one.
   *
   * The alternative route is better anyway and needs no permission from
   * them: HiringCafe aggregates employers' own ATS boards, and those
   * boards are already reachable directly through the Greenhouse,
   * Ashby, Lever and SmartRecruiters connectors.
   */
  "hiringcafe",
  /*
   * Unstop is the closest thing to a solved problem in this list, and
   * still not solved. Its robots.txt explicitly Allows /api/public/*,
   * and those endpoints do return real hackathon, internship and job
   * JSON unauthenticated. Against that: its bundle ships a blocklist of
   * automated clients (curl, axios, wget, Apache-HttpClient), and its
   * legal pages are JS- and cookie-gated, so the terms that would settle
   * the question cannot be read at all.
   *
   * Permission that cannot be verified is not permission. This is the
   * single highest-value source for Indian student opportunities, so the
   * action is to ask Unstop in writing, citing their own robots.txt —
   * not to find a user-agent that gets through.
   */
  "unstop",
  /*
   * Kaggle's public API is documented and free, and its competition
   * endpoints return exactly what this product wants. It answers 401 to
   * every request without an account token, and tokens are issued to a
   * signed-in human account — so using it means automating access to a
   * personal account rather than consuming a public feed.
   *
   * Not a technical obstacle to route around: the token *is* the
   * authentication, and bypassing authentication is off the table.
   */
  "kaggle",
  /*
   * Buddy4Study would be the single best scholarship source for Indian
   * students, and the catalogue currently has zero scholarships.
   *
   * Its robots.txt is permissive. Its terms are not readable: the legal
   * pages render client-side and return 57 characters to an honest
   * client, so the document that would grant or refuse permission cannot
   * be fetched. Permissive robots plus unreadable terms is not consent —
   * robots.txt governs crawling, not reuse.
   *
   * The action is to write and ask.
   */
  "buddy4study",
  /*
   * DAAD's scholarship database is public and its canonical path is
   * allowed by robots.txt — but every endpoint that returns the data
   * itself sits under /app-*, which robots.txt disallows. Honouring that
   * leaves nothing to ingest.
   */
  "daad",
  "hackerearth",
  "hackerrank",
  "acciojob",
  "internshala",
  "foundit",
  "cutshort",
  "hirist",
  "apna",
  "wellfound",
  "instahyre",
  "naukri",
  "linkedin",
  "indeed",
  "glassdoor",
]);

/**
 * Placeholders that nothing is blocking except the work.
 *
 * Listed explicitly so the check below can prove the two sets cover every
 * placeholder — a source added to the catalog without being classified here
 * fails the build rather than quietly defaulting to the flattering answer.
 */
const UNBUILT = new Set(["freshersworld"]);

{
  const placeholders = SOURCE_CATALOG.filter((s) => s.kind === "PLACEHOLDER");
  const unclassified = placeholders.filter(
    (s) => !AUTHORIZATION_BLOCKED.has(s.id) && !UNBUILT.has(s.id),
  );
  if (unclassified.length > 0) {
    throw new Error(
      "Unclassified placeholder sources in coverage.ts: " +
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
}

export function coverageStatus(
  meta: SourceMeta,
  activity: SourceActivity,
): CoverageStatus {
  if (meta.kind === "PLACEHOLDER") {
    return AUTHORIZATION_BLOCKED.has(meta.id)
      ? "awaiting-authorization"
      : "not-implemented";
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
  "awaiting-authorization",
  "not-implemented",
];
