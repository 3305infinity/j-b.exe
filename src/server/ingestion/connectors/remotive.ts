import { SOURCE_META } from "@/lib/sources/catalog";
import { clean, htmlToText, toIsoDate } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Remotive remote jobs.
 *
 * GET https://remotive.com/api/remote-jobs?category=…&limit=N
 *
 * ## Terms, and how this connector satisfies them
 *
 * Remotive publishes its conditions inside the payload itself. They are
 * specific, and each one is met here:
 *
 *   "link back to the URL found on Remotive"   -> `applicationUrl` is their
 *                                                 URL, never rewritten
 *   "mention Remotive as a source"             -> source attribution is
 *                                                 shown on every card
 *   "do not submit to third party sites"       -> nothing is republished
 *                                                 onward from here
 *   "displaying jobs to collect signups is a
 *    breach"                                   -> browsing and job detail
 *                                                 are public; only saving
 *                                                 and tracking need an
 *                                                 account
 *   "max. 4 times a day"                       -> sync interval is 360
 *                                                 minutes, which is exactly
 *                                                 four
 *
 * That last one is why `defaultSyncIntervalMinutes` is not tunable downward
 * for this source without breaking the terms, and the catalogue entry says
 * so. Listings are also delayed 24 hours by Remotive deliberately; that is
 * their attribution window, not staleness on our side.
 */

interface RemotiveJob {
  id: number;
  url: string;
  title: string;
  company_name: string;
  category?: string;
  job_type?: string;
  candidate_required_location?: string;
  publication_date?: string;
  salary?: string;
  tags?: string[];
  description?: string;
}

interface RemotivePayload {
  jobs?: RemotiveJob[];
  "job-count"?: number;
}

const BASE = "https://remotive.com/api/remote-jobs";

/** Board identifiers are Remotive's own category slugs, or "all". */
function buildUrl(board: string, limit: number): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (board && board !== "all") params.set("category", board);
  return `${BASE}?${params.toString()}`;
}

/**
 * Remotive's `job_type` is a slug like "full_time" or "contract".
 *
 * Returned as readable text for the classifier, which reads employment type
 * and title together.
 */
function readableType(jobType?: string): string | undefined {
  const value = clean(jobType);
  if (!value) return undefined;
  return value.replace(/[_-]+/g, " ");
}

export const remotiveConnector: JobConnector = {
  meta: SOURCE_META.remotive,

  validateBoard(boardIdentifier) {
    const value = boardIdentifier.trim();
    if (!value) {
      return { ok: false, reason: "Use a Remotive category slug, or 'all'" };
    }
    if (!/^[a-z0-9-]+$/i.test(value)) {
      return { ok: false, reason: "Category slugs are letters, digits and hyphens" };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier, http: HttpClient) {
    const data = await http.getJson<RemotivePayload>(
      buildUrl(boardIdentifier.trim(), 1),
    );
    const jobCount = data["job-count"] ?? data.jobs?.length ?? 0;
    return { ok: (data.jobs?.length ?? 0) > 0, jobCount };
  },

  async fetchJobs({
    board,
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];

    const data = await http.getJson<RemotivePayload>(
      buildUrl(board.boardIdentifier.trim(), limit),
    );

    const items = data.jobs ?? [];

    for (const item of items.slice(0, limit)) {
      if (!item.id || !item.title || !item.url) {
        warnings.push("Skipped a Remotive job missing id/title/url");
        continue;
      }

      const html = clean(item.description);

      jobs.push({
        externalId: String(item.id),
        // Remotive's own page. Their terms require linking back to it, and
        // it is also genuinely where the apply flow starts.
        externalUrl: item.url,
        applicationUrl: item.url,
        title: item.title.trim(),
        companyName: clean(item.company_name) ?? "Unknown",
        // Remotive's "location" is a candidate eligibility region, e.g.
        // "USA Only" or "Worldwide" — it is a restriction, not an office.
        location: clean(item.candidate_required_location),
        workMode: "remote",
        employmentType: readableType(item.job_type),
        department: clean(item.category),
        descriptionHtml: html,
        descriptionText: html ? htmlToText(html) : undefined,
        postedAt: toIsoDate(item.publication_date),
        // `salary` is free text ("$50k-$70k", "competitive"). It is passed
        // through as the source's own wording for the extractor to read,
        // and never parsed into figures here.
        salary: clean(item.salary) ? { raw: clean(item.salary) } : undefined,
        skills: (item.tags ?? []).filter(Boolean),
        raw: item,
      });
    }

    if (items.length > limit) {
      warnings.push(
        `Remotive returned ${items.length} jobs; capped at ${limit}`,
      );
    }

    logger.debug("remotive fetched", {
      board: board.boardIdentifier,
      count: jobs.length,
    });

    return { jobs, warnings };
  },
};
