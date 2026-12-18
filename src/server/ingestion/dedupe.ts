import { companyKey, slugify } from "@/server/ingestion/text";
import type { NormalizedJob } from "@/server/ingestion/normalize";

/**
 * Duplicate detection across sources.
 *
 * The same job legitimately appears on a company's Greenhouse board and on an
 * aggregator. We want one canonical Opportunity with several
 * OpportunitySource rows, not two listings.
 *
 * Matching runs in confidence order and stops at the first hit:
 *
 *   1. Same source + same external id   — the same row, re-fetched.
 *   2. Same application URL             — unambiguous; it is literally the
 *                                         same apply page.
 *   3. Same company + title + location  — the canonical slug.
 *   4. Same company + near-identical title + same location — catches
 *                                         "Senior Engineer" vs
 *                                         "Senior Engineer (Remote)".
 *
 * Nothing weaker than that is used. A fuzzy title match *without* a location
 * match is deliberately not a duplicate: companies really do post the same
 * role in several cities.
 */

export type MatchReason =
  | "external-id"
  | "application-url"
  | "canonical-slug"
  | "fuzzy-title";

export interface DedupeCandidate {
  opportunityId: string;
  slug: string;
  companySlug: string;
  title: string;
  location: string | null;
  applicationUrl: string;
  /**
   * Which source rows this opportunity already carries.
   *
   * Used by the same-source rule below. Optional so that a caller which
   * cannot cheaply supply them still gets every other protection.
   */
  refs?: { sourceId: string; externalId: string }[];
}

export interface DedupeMatch {
  opportunityId: string;
  reason: MatchReason;
  confidence: number;
}

/**
 * Strips tracking parameters and trailing slashes so two links to the same
 * apply page compare equal.
 */
export function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";

    /*
     * Tracking only. `gh_jid` is deliberately **not** here, though it used
     * to be: it is Greenhouse's job id, not a campaign tag.
     *
     * Plenty of employers host every vacancy at one fixed apply path and
     * identify the posting solely by that parameter — cclim.cclgroup.com,
     * instacart, databricks — so dropping it reduced every one of their
     * openings to the same key, and the URL rung then merged them at 0.98
     * confidence. It had taken 848 distinct Databricks postings down to a
     * single listing, 460 at MongoDB and 112 at Instacart: sixteen rows
     * standing in for more than fifteen hundred real vacancies.
     *
     * `gh_src` stays, because that one really is the referral tag.
     */
    const drop = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "gh_src",
      "lever-source",
      "source",
      "ref",
      "referrer",
      "trackingTag",
    ];
    for (const key of drop) url.searchParams.delete(key);

    const params = [...url.searchParams.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    url.search = "";
    for (const [k, v] of params) url.searchParams.append(k, v);

    const path = url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

/** Title with seniority-neutral noise removed, for fuzzy comparison. */
export function titleKey(title: string): string {
  return slugify(
    title
      .toLowerCase()
      // Parenthesised and bracketed qualifiers: "(Remote)", "[Contract]".
      .replace(/\([^)]*\)/g, " ")
      .replace(/\[[^\]]*\]/g, " ")
      // Trailing location or req-id suffixes after a dash or pipe.
      .replace(/\s[–—\-|]\s.*$/, " ")
      .replace(/\b(m\/f\/d|m\/w\/d|f\/m\/d|all genders|remote|hybrid|onsite|on-site)\b/g, " ")
      .replace(/\b(req|requisition|job)\s*#?\s*\d+\b/g, " "),
    80,
  );
}

/** Location reduced to a comparable key; null stays distinct from "". */
export function locationKey(location: string | null): string {
  if (!location) return "";
  return slugify(
    location
      .toLowerCase()
      .replace(/\b(remote|hybrid|on-?site|work from home|wfh)\b/g, " "),
    60,
  );
}

export interface DedupeIndex {
  byUrl: Map<string, string>;
  bySlug: Map<string, string>;
  byFuzzy: Map<string, string>;
  /**
   * For each title-derived key, the source postings behind it.
   *
   * See the same-source rule in `findDuplicate`: a title is only a
   * usable identifier while one posting per source claims it.
   */
  claims: Map<string, Set<string>>;
}

function claim(
  index: DedupeIndex,
  key: string,
  sourceId: string | undefined,
  externalId: string,
): void {
  if (!sourceId) return;
  const set = index.claims.get(key) ?? new Set<string>();
  set.add(`${sourceId}\u0000${externalId}`);
  index.claims.set(key, set);
}

/**
 * Has this title already been claimed by a *different* posting from the
 * same source?
 *
 * If so the title is not an identifier here, and merging on it would
 * destroy a real vacancy. HCL Technologies publish four separate
 * requisitions all titled "Hunter"; the first careers-site crawl
 * collapsed them into one listing with four source rows, which is both
 * wrong and almost impossible to notice afterwards.
 *
 * The source is the authority on this. Two different external ids from
 * one publisher is that publisher saying these are two different things
 * — exactly the statement `selfIdentifying` makes for portals, applied
 * per key instead of per source, so it costs no cross-source merging.
 */
function claimedByAnother(
  index: DedupeIndex,
  key: string,
  sourceId: string | undefined,
  externalId: string,
): boolean {
  if (!sourceId) return false;
  const set = index.claims.get(key);
  if (!set) return false;
  const mine = `${sourceId}\u0000${externalId}`;
  for (const entry of set) {
    if (entry !== mine && entry.startsWith(`${sourceId}\u0000`)) return true;
  }
  return false;
}

export function buildIndex(candidates: DedupeCandidate[]): DedupeIndex {
  const index: DedupeIndex = {
    byUrl: new Map(),
    bySlug: new Map(),
    byFuzzy: new Map(),
    claims: new Map(),
  };

  for (const c of candidates) {
    index.byUrl.set(normalizeUrl(c.applicationUrl), c.opportunityId);
    index.bySlug.set(c.slug, c.opportunityId);
    const fuzzy = fuzzyKey(c.companySlug, c.title, c.location);
    index.byFuzzy.set(fuzzy, c.opportunityId);

    for (const ref of c.refs ?? []) {
      claim(index, c.slug, ref.sourceId, ref.externalId);
      claim(index, fuzzy, ref.sourceId, ref.externalId);
    }
  }

  return index;
}

export function fuzzyKey(
  companySlug: string,
  title: string,
  location: string | null,
): string {
  return `${companySlug}::${titleKey(title)}::${locationKey(location)}`;
}

/**
 * Finds an existing Opportunity this job should merge into.
 *
 * `existingBySourceExternalId` short-circuits the common case: the same
 * source reporting the same posting it reported last run.
 */
export interface DedupeOptions {
  /** See `SourceMeta.selfIdentifying`. */
  selfIdentifying?: boolean;
  /**
   * The source currently being ingested.
   *
   * Lets the title steps tell "another publisher carrying this job" from
   * "this publisher's other job of the same name", which are opposite
   * answers and look identical without it.
   */
  sourceId?: string;
}

export function findDuplicate(
  job: NormalizedJob,
  index: DedupeIndex,
  existingBySourceExternalId?: string,
  options: DedupeOptions = {},
): DedupeMatch | null {
  if (existingBySourceExternalId) {
    return {
      opportunityId: existingBySourceExternalId,
      reason: "external-id",
      confidence: 1,
    };
  }

  /*
   * A self-identifying source has already told us what is distinct: its
   * external ids. Every heuristic below is tuned for job boards and
   * misreads programme names, so for these sources an id we have not seen
   * before means a new opportunity, full stop.
   *
   * This is only about matching a portal's listings against *other*
   * listings. They are still indexed, so another publisher carrying the
   * same scheme can merge into one of them.
   */
  if (options.selfIdentifying) return null;

  const urlMatch = index.byUrl.get(normalizeUrl(job.applicationUrl));
  if (urlMatch) {
    return {
      opportunityId: urlMatch,
      reason: "application-url",
      confidence: 0.98,
    };
  }

  const slugMatch = index.bySlug.get(job.slug);
  if (
    slugMatch &&
    !claimedByAnother(index, job.slug, options.sourceId, job.externalId)
  ) {
    return { opportunityId: slugMatch, reason: "canonical-slug", confidence: 0.9 };
  }

  const fuzzyK = fuzzyKey(job.companySlug, job.title, job.location);
  const fuzzy = index.byFuzzy.get(fuzzyK);
  if (
    fuzzy &&
    !claimedByAnother(index, fuzzyK, options.sourceId, job.externalId)
  ) {
    return { opportunityId: fuzzy, reason: "fuzzy-title", confidence: 0.75 };
  }

  return null;
}

/** Adds a freshly created job to the index so a batch self-deduplicates. */
export function indexJob(
  index: DedupeIndex,
  job: NormalizedJob,
  opportunityId: string,
  options: DedupeOptions = {},
): void {
  /*
   * A portal's apply page is deliberately kept out of the URL index.
   * Indexing it would point the whole portal at whichever scheme was
   * ingested first, so any later listing linking to that page would merge
   * into an unrelated scheme.
   *
   * Slug and title below are still indexed: those identify the programme
   * rather than the portal, and they are what lets a second publisher of
   * the same scheme collapse into this listing instead of duplicating it.
   */
  if (!options.selfIdentifying) {
    index.byUrl.set(normalizeUrl(job.applicationUrl), opportunityId);
  }

  const fuzzy = fuzzyKey(job.companySlug, job.title, job.location);

  /*
   * Recorded before the key is written, so the next posting of the same
   * name from this same source sees that the title is already spoken
   * for and does not merge into it.
   */
  claim(index, job.slug, options.sourceId, job.externalId);
  claim(index, fuzzy, options.sourceId, job.externalId);

  index.bySlug.set(job.slug, opportunityId);
  index.byFuzzy.set(fuzzy, opportunityId);
}

/** Company identity across sources, where names vary in punctuation. */
export function companySlugFor(name: string): string {
  return slugify(companyKey(name), 80) || slugify(name, 80);
}
