import { SOURCE_META } from "@/lib/sources/catalog";
import { clean, htmlToText } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Arbeitnow job board.
 *
 * GET https://www.arbeitnow.com/api/job-board-api
 *
 * A documented free job-board API, 300 listings per page with cursor
 * paging. `robots.txt` disallows nothing. Coverage is Europe-heavy, which
 * complements the US-weighted ATS boards and the remote aggregators.
 *
 * Two quirks worth knowing, both handled below:
 *
 *  - `description` arrives HTML-escaped *twice* (`&lt;h2 …`), so it has to
 *    be unescaped before the HTML is stripped, or the text reads as markup.
 *  - `created_at` is a Unix timestamp in **seconds**, not milliseconds.
 *    Treating it as milliseconds would date every posting to 1970.
 *
 * `remote` is a real boolean here rather than something inferred from the
 * location string, so work mode is only set when Arbeitnow states it.
 */

interface ArbeitnowJob {
  slug: string;
  url: string;
  title: string;
  company_name?: string;
  location?: string;
  remote?: boolean;
  job_types?: string[];
  tags?: string[];
  description?: string;
  created_at?: number;
}

interface ArbeitnowPayload {
  data?: ArbeitnowJob[];
  links?: { next?: string | null };
}

const BASE = "https://www.arbeitnow.com/api/job-board-api";

/** Decodes the HTML entities Arbeitnow wraps its markup in. */
function unescapeHtml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Seconds since epoch, as Arbeitnow sends it. */
function fromUnixSeconds(value?: number): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const ms = value * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export const arbeitnowConnector: JobConnector = {
  meta: SOURCE_META.arbeitnow,

  validateBoard(boardIdentifier) {
    const value = boardIdentifier.trim();
    // One feed; the identifier only names it.
    if (value !== "all") {
      return { ok: false, reason: "Arbeitnow exposes a single feed: use 'all'" };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http: HttpClient) {
    const data = await http.getJson<ArbeitnowPayload>(BASE);
    const jobCount = data.data?.length ?? 0;
    return { ok: jobCount > 0, jobCount };
  },

  async fetchJobs({
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];
    const seen = new Set<string>();

    let url: string | null = BASE;
    let page = 0;

    while (url && jobs.length < limit) {
      const data: ArbeitnowPayload = await http.getJson<ArbeitnowPayload>(url);
      const batch = data.data ?? [];
      if (batch.length === 0) break;

      for (const item of batch) {
        if (jobs.length >= limit) break;

        if (!item.slug || !item.title || !item.url) {
          warnings.push("Skipped an Arbeitnow job missing slug/title/url");
          continue;
        }
        if (seen.has(item.slug)) continue;
        seen.add(item.slug);

        const html = item.description
          ? unescapeHtml(item.description)
          : undefined;

        jobs.push({
          externalId: item.slug,
          externalUrl: item.url,
          applicationUrl: item.url,
          title: item.title.trim(),
          companyName: clean(item.company_name) ?? "Unknown",
          location: clean(item.location),
          // Only when Arbeitnow says so. It is a real boolean here, so
          // nothing has to be guessed from the location text.
          workMode: item.remote === true ? "remote" : undefined,
          employmentType: (item.job_types ?? []).filter(Boolean).join(", ") || undefined,
          descriptionHtml: html,
          descriptionText: html ? htmlToText(html) : undefined,
          postedAt: fromUnixSeconds(item.created_at),
          skills: (item.tags ?? []).filter(Boolean),
          raw: item,
        });
      }

      url = data.links?.next ?? null;
      page++;
      if (page >= 10) {
        warnings.push("Stopped paging Arbeitnow at 10 pages");
        break;
      }
    }

    logger.debug("arbeitnow fetched", { count: jobs.length, pages: page });

    return { jobs, warnings };
  },
};
