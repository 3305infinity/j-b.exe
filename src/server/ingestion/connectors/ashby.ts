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
 * Ashby Posting API.
 *
 * GET https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true
 *
 * Verified against a live board. Ashby gives an explicit `isRemote` flag and
 * optional compensation — the latter only when the employer opts in, so it is
 * frequently absent and must not be inferred.
 */

interface AshbyCompensationComponent {
  summary?: string;
  compensationType?: string;
  interval?: string;
  currencyCode?: string;
  minValue?: number;
  maxValue?: number;
}

interface AshbyCompensationTier {
  id?: string;
  tierSummary?: string;
  components?: AshbyCompensationComponent[];
}

interface AshbyJob {
  id: string;
  title: string;
  location?: string;
  secondaryLocations?: { location?: string }[];
  department?: string;
  team?: string;
  isRemote?: boolean;
  employmentType?: string;
  descriptionHtml?: string;
  descriptionPlain?: string;
  publishedAt?: string;
  jobUrl: string;
  applyUrl?: string;
  compensation?: {
    compensationTierSummary?: string;
    scrapeableCompensationSalarySummary?: string;
    compensationTiers?: AshbyCompensationTier[];
    summaryComponents?: AshbyCompensationComponent[];
  };
}

interface AshbyResponse {
  jobs?: AshbyJob[];
  apiVersion?: string;
}

const BASE = "https://api.ashbyhq.com/posting-api/job-board";

function parseInterval(interval?: string): string | undefined {
  if (!interval) return undefined;
  const v = interval.toUpperCase();
  if (v.includes("YEAR")) return "year";
  if (v.includes("MONTH")) return "month";
  if (v.includes("WEEK")) return "week";
  if (v.includes("HOUR")) return "hour";
  if (v.includes("DAY")) return "day";
  return undefined;
}

/**
 * Ashby's compensation block is a list of components (salary, equity,
 * bonus). Only the salary component is usable as a pay range, and only when
 * it carries a currency and an interval.
 */
function extractSalary(job: AshbyJob): RawJob["salary"] {
  const comp = job.compensation;
  if (!comp) return undefined;

  const components =
    comp.summaryComponents ??
    comp.compensationTiers?.flatMap((t) => t.components ?? []) ??
    [];

  const salary = components.find(
    (c) => (c.compensationType ?? "").toUpperCase() === "SALARY",
  );

  const period = parseInterval(salary?.interval);
  if (!salary || !period) return undefined;
  if (salary.minValue === undefined && salary.maxValue === undefined) {
    return undefined;
  }

  return {
    min: salary.minValue,
    max: salary.maxValue,
    currency: salary.currencyCode,
    period,
    raw: clean(
      comp.scrapeableCompensationSalarySummary ??
        comp.compensationTierSummary ??
        salary.summary,
    ),
  };
}

export const ashbyConnector: JobConnector = {
  meta: SOURCE_META.ashby,

  validateBoard(boardIdentifier) {
    if (!slugLike(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "Ashby board names are lowercase alphanumeric, e.g. the 'ramp' in jobs.ashbyhq.com/ramp",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier: string, http: HttpClient) {
    try {
      const data = await http.getJson<AshbyResponse>(
        `${BASE}/${encodeURIComponent(boardIdentifier)}`,
      );
      const count = data.jobs?.length ?? 0;
      return count > 0
        ? { ok: true, jobCount: count }
        : { ok: false, jobCount: 0, reason: "No postings returned" };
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

    const data = await http.getJson<AshbyResponse>(
      `${BASE}/${encodeURIComponent(board.boardIdentifier)}?includeCompensation=true`,
      { signal: ctx.signal },
    );

    const raw = data.jobs ?? [];
    logger.debug("ashby fetched", {
      board: board.boardIdentifier,
      count: raw.length,
    });

    const jobs: RawJob[] = [];

    for (const job of raw.slice(0, limit)) {
      if (!job.id || !job.title || !job.jobUrl) {
        warnings.push(
          `Skipped an Ashby posting missing id/title/jobUrl on ${board.boardIdentifier}`,
        );
        continue;
      }

      const html = clean(job.descriptionHtml);

      jobs.push({
        externalId: job.id,
        externalUrl: job.jobUrl,
        applicationUrl: job.applyUrl ?? job.jobUrl,
        title: job.title.trim(),
        companyName: board.companyName ?? board.boardIdentifier,
        location: clean(job.location),
        // Ashby states remoteness explicitly; hybrid is not expressible here,
        // so a false flag means "not remote", not "on-site for certain".
        workMode: job.isRemote === true ? "remote" : undefined,
        employmentType: clean(job.employmentType),
        department: clean(job.department ?? job.team),
        descriptionHtml: html,
        descriptionText: html
          ? htmlToText(html)
          : clean(job.descriptionPlain),
        postedAt: toIsoDate(job.publishedAt),
        salary: extractSalary(job),
        raw: job,
      });
    }

    if (raw.length > limit) {
      warnings.push(
        `Board ${board.boardIdentifier} returned ${raw.length} postings; capped at ${limit}`,
      );
    }

    return { jobs, warnings };
  },
};
