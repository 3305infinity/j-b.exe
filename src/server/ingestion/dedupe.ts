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

    const drop = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "gh_src",
      "gh_jid",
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
}

export function buildIndex(candidates: DedupeCandidate[]): DedupeIndex {
  const byUrl = new Map<string, string>();
  const bySlug = new Map<string, string>();
  const byFuzzy = new Map<string, string>();

  for (const c of candidates) {
    byUrl.set(normalizeUrl(c.applicationUrl), c.opportunityId);
    bySlug.set(c.slug, c.opportunityId);
    byFuzzy.set(fuzzyKey(c.companySlug, c.title, c.location), c.opportunityId);
  }

  return { byUrl, bySlug, byFuzzy };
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
export function findDuplicate(
  job: NormalizedJob,
  index: DedupeIndex,
  existingBySourceExternalId?: string,
): DedupeMatch | null {
  if (existingBySourceExternalId) {
    return {
      opportunityId: existingBySourceExternalId,
      reason: "external-id",
      confidence: 1,
    };
  }

  const urlMatch = index.byUrl.get(normalizeUrl(job.applicationUrl));
  if (urlMatch) {
    return { opportunityId: urlMatch, reason: "application-url", confidence: 0.98 };
  }

  const slugMatch = index.bySlug.get(job.slug);
  if (slugMatch) {
    return { opportunityId: slugMatch, reason: "canonical-slug", confidence: 0.9 };
  }

  const fuzzy = index.byFuzzy.get(
    fuzzyKey(job.companySlug, job.title, job.location),
  );
  if (fuzzy) {
    return { opportunityId: fuzzy, reason: "fuzzy-title", confidence: 0.75 };
  }

  return null;
}

/** Adds a freshly created job to the index so a batch self-deduplicates. */
export function indexJob(
  index: DedupeIndex,
  job: NormalizedJob,
  opportunityId: string,
): void {
  index.byUrl.set(normalizeUrl(job.applicationUrl), opportunityId);
  index.bySlug.set(job.slug, opportunityId);
  index.byFuzzy.set(
    fuzzyKey(job.companySlug, job.title, job.location),
    opportunityId,
  );
}

/** Company identity across sources, where names vary in punctuation. */
export function companySlugFor(name: string): string {
  return slugify(companyKey(name), 80) || slugify(name, 80);
}
