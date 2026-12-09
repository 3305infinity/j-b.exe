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
 * Jobicy remote jobs.
 *
 * GET https://jobicy.com/api/v2/remote-jobs?count=N&geo=…&industry=…
 *
 * Jobicy states its conditions in the response body, and they are short:
 * credit Jobicy with a direct link to the source, and make every apply
 * button go to the original job URL from the feed. Both are structural here
 * — `applicationUrl` is their URL and source attribution shows on every
 * card — so no special handling is needed to comply.
 *
 * Unlike the ATS connectors, this is an aggregator: one board covers many
 * employers. Board identifiers are Jobicy's own geo filters (`anywhere`,
 * `india`, `usa`, …) or `all`, which is how the same connector gives both
 * worldwide-remote and India-remote coverage.
 *
 * Jobicy also publishes `expiryDate`, which most job sources do not. It is
 * carried through as a real deadline rather than discarded.
 */

interface JobicyJob {
  id: number;
  url: string;
  jobTitle: string;
  companyName?: string;
  companySlug?: string;
  jobGeo?: string;
  jobLevel?: string;
  jobType?: string[];
  jobIndustry?: string[];
  jobDescription?: string;
  jobExcerpt?: string;
  pubDate?: string;
  expiryDate?: string;
}

interface JobicyPayload {
  jobs?: JobicyJob[];
  jobCount?: number;
}

const BASE = "https://jobicy.com/api/v2/remote-jobs";

/** Jobicy caps `count` at 50 per request. */
const MAX_COUNT = 50;

function buildUrl(board: string, count: number): string {
  const params = new URLSearchParams({
    count: String(Math.min(count, MAX_COUNT)),
  });
  if (board && board !== "all") params.set("geo", board);
  return `${BASE}?${params.toString()}`;
}

/**
 * Jobicy's `jobLevel` is free text like "Any", "Senior", "Entry-level".
 *
 * Returned verbatim for the classifier to read alongside the title. "Any"
 * is dropped: it carries no information and would otherwise look like a
 * stated requirement.
 */
function experienceSignal(level?: string): string | undefined {
  const value = clean(level);
  if (!value || /^any$/i.test(value)) return undefined;
  return value;
}

export const jobicyConnector: JobConnector = {
  meta: SOURCE_META.jobicy,

  validateBoard(boardIdentifier) {
    const value = boardIdentifier.trim();
    if (!value) {
      return { ok: false, reason: "Use a Jobicy geo slug, or 'all'" };
    }
    if (!/^[a-z0-9-]+$/i.test(value)) {
      return { ok: false, reason: "Geo slugs are letters, digits and hyphens" };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier, http: HttpClient) {
    const data = await http.getJson<JobicyPayload>(
      buildUrl(boardIdentifier.trim(), 5),
    );
    const jobCount = data.jobs?.length ?? 0;
    return { ok: jobCount > 0, jobCount };
  },

  async fetchJobs({
    board,
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];

    const data = await http.getJson<JobicyPayload>(
      buildUrl(board.boardIdentifier.trim(), limit),
    );

    for (const item of data.jobs ?? []) {
      if (jobs.length >= limit) break;

      if (!item.id || !item.jobTitle || !item.url) {
        warnings.push("Skipped a Jobicy job missing id/title/url");
        continue;
      }

      const html = clean(item.jobDescription);
      const types = (item.jobType ?? []).filter(Boolean);

      jobs.push({
        externalId: String(item.id),
        // Jobicy's own page, which their terms require apply buttons to
        // point at — and which is genuinely where the apply flow starts.
        externalUrl: item.url,
        applicationUrl: item.url,
        title: item.jobTitle.trim(),
        companyName: clean(item.companyName) ?? "Unknown",
        // `jobGeo` is a candidate eligibility region ("Poland", "Anywhere"),
        // not an office address.
        location: clean(item.jobGeo),
        workMode: "remote",
        employmentType:
          [types.join(", "), experienceSignal(item.jobLevel)]
            .filter(Boolean)
            .join(" ") || undefined,
        department: (item.jobIndustry ?? []).filter(Boolean).join(", ") || undefined,
        descriptionHtml: html,
        descriptionText: html ? htmlToText(html) : clean(item.jobExcerpt),
        postedAt: toIsoDate(item.pubDate),
        // Rare and valuable: most job sources state no closing date at all.
        deadline: toIsoDate(item.expiryDate),
        raw: item,
      });
    }

    logger.debug("jobicy fetched", {
      board: board.boardIdentifier,
      count: jobs.length,
    });

    return { jobs, warnings };
  },
};
