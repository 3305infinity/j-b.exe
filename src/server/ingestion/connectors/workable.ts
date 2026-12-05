import { SOURCE_META } from "@/lib/sources/catalog";
import { clean, htmlToText, slugLike, toIsoDate } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Workable account widget API.
 *
 * GET https://apply.workable.com/api/v1/widget/accounts/{account}?details=true
 *
 * Verified against a live account. Two quirks drive the handling below:
 *
 *  - Workable answers 200 with an empty `jobs` array for accounts with no
 *    open roles, so "exists" and "has postings" are different questions.
 *    `probeBoard` reports both.
 *
 *  - A role open in several cities is returned as one row per location, all
 *    sharing a single `shortcode` and a single apply URL. That is one job
 *    open in several places, not several jobs. Rows are grouped by shortcode
 *    and their locations combined, so the listing matches what the employer
 *    actually posted. Emitting one listing per row instead would show the
 *    same job repeatedly in search results, all pointing at the same page.
 */

interface WorkableJob {
  title: string;
  shortcode: string;
  code?: string;
  employment_type?: string;
  telecommuting?: boolean;
  department?: string;
  url: string;
  shortlink?: string;
  application_url?: string;
  published_on?: string;
  created_at?: string;
  country?: string;
  city?: string;
  state?: string;
  description?: string;
  requirements?: string;
  benefits?: string;
  locations?: {
    country?: string;
    countryCode?: string;
    city?: string;
    region?: string;
  }[];
}

interface WorkableResponse {
  name?: string;
  description?: string;
  jobs?: WorkableJob[];
}

const BASE = "https://apply.workable.com/api/v1/widget/accounts";

export const workableConnector: JobConnector = {
  meta: SOURCE_META.workable,

  validateBoard(boardIdentifier) {
    if (!slugLike(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "Workable account slugs are lowercase alphanumeric, e.g. the 'moneyfarm' in apply.workable.com/moneyfarm",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier: string, http: HttpClient) {
    try {
      const data = await http.getJson<WorkableResponse>(
        `${BASE}/${encodeURIComponent(boardIdentifier)}?details=true`,
      );
      const count = data.jobs?.length ?? 0;
      // The account exists if we got a name back, even with zero postings.
      return data.name
        ? { ok: true, jobCount: count }
        : { ok: false, jobCount: count, reason: "No account name in response" };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const { board, http, limit, logger } = ctx;
    const warnings: string[] = [];

    const data = await http.getJson<WorkableResponse>(
      `${BASE}/${encodeURIComponent(board.boardIdentifier)}?details=true`,
      { signal: ctx.signal },
    );

    const raw = data.jobs ?? [];
    logger.debug("workable fetched", {
      board: board.boardIdentifier,
      count: raw.length,
    });

    // Group by shortcode first: several rows can describe one posting.
    const grouped = new Map<string, WorkableJob[]>();

    for (const job of raw) {
      if (!job.shortcode || !job.title || !job.url) {
        warnings.push(
          `Skipped a Workable posting missing shortcode/title/url on ${board.boardIdentifier}`,
        );
        continue;
      }
      const bucket = grouped.get(job.shortcode);
      if (bucket) bucket.push(job);
      else grouped.set(job.shortcode, [job]);
    }

    const jobs: RawJob[] = [];

    for (const [shortcode, rows] of [...grouped.entries()].slice(0, limit)) {
      const job = rows[0];

      // Every distinct place this role is open, in payload order.
      const places: string[] = [];
      for (const row of rows) {
        for (const loc of row.locations ?? [{
          city: row.city,
          region: row.state,
          country: row.country,
        }]) {
          const place = clean(
            [loc.city, loc.region, loc.country].filter(Boolean).join(", "),
          );
          if (place && !places.includes(place)) places.push(place);
        }
      }

      const primary = job.locations?.[0];
      const city = clean(job.city ?? primary?.city);
      const country = clean(job.country ?? primary?.country);

      const location =
        places.length > 0
          ? places.join(" · ")
          : clean([city, country].filter(Boolean).join(", "));

      if (rows.length > 1) {
        warnings.push(
          `Combined ${rows.length} location rows for Workable posting ${shortcode} (${job.title})`,
        );
      }

      const html =
        [job.description, job.requirements, job.benefits]
          .filter(Boolean)
          .join("\n") || undefined;

      jobs.push({
        externalId: shortcode,
        externalUrl: job.url,
        applicationUrl: job.application_url ?? job.shortlink ?? job.url,
        title: job.title.trim(),
        // Workable gives the real account name; prefer it over the slug.
        companyName:
          board.companyName ?? clean(data.name) ?? board.boardIdentifier,
        location,
        // City and country stay single-valued; they describe the primary row.
        city,
        country,
        // `telecommuting` is only trustworthy when true.
        workMode: job.telecommuting === true ? "remote" : undefined,
        employmentType: clean(job.employment_type),
        department: clean(job.department),
        descriptionHtml: html,
        descriptionText: html ? htmlToText(html) : undefined,
        postedAt: toIsoDate(job.published_on ?? job.created_at),
        raw: rows.length > 1 ? rows : job,
      });
    }

    if (grouped.size > limit) {
      warnings.push(
        `Board ${board.boardIdentifier} returned ${grouped.size} postings; capped at ${limit}`,
      );
    }

    return { jobs, warnings };
  },
};
