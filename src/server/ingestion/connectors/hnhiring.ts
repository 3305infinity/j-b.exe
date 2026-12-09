import { SOURCE_META } from "@/lib/sources/catalog";
import { clean } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Hacker News job posts.
 *
 * GET https://hn.algolia.com/api/v1/search_by_date?tags=job
 *
 * Hacker News's own search API, operated by Algolia on HN's behalf and
 * documented publicly. No key, no auth.
 *
 * These are the "X (YC S20) Is Hiring a Core Database Engineer" front-page
 * posts. Each carries a `url` pointing at the company's own posting, which
 * makes this one of the few aggregators where the application link is the
 * employer's page rather than the aggregator's.
 *
 * ## The hard part: a title is not a job record
 *
 * HN gives a headline and a link, and nothing else. There is no company
 * field, no location, no description. So the company is parsed out of the
 * title — and only when the title follows the conventional shape. A post
 * that does not parse is skipped rather than guessed at: inventing an
 * employer name is worse than not listing the job.
 *
 * Nothing else is inferred. Location, salary, employment type and
 * description are all left unset, because HN genuinely does not state them.
 * The extraction pipeline will find nothing, which is the correct outcome.
 */

interface HnHit {
  objectID: string;
  title?: string | null;
  url?: string | null;
  author?: string;
  created_at?: string;
}

interface HnResponse {
  hits?: HnHit[];
  nbPages?: number;
}

const BASE = "https://hn.algolia.com/api/v1/search_by_date";

/** Algolia's per-page ceiling for this endpoint. */
const PER_PAGE = 100;

/**
 * Pulls the employer out of an HN job title.
 *
 * The conventional shapes are:
 *   "Stripe (YC S09) Is Hiring a Backend Engineer"
 *   "QuestDB Is Hiring a Core Database Engineer"
 *   "Acme – Hiring Senior Rust Engineers"
 *
 * The company is whatever precedes the hiring verb, with any YC batch
 * parenthetical removed. Returns null when the title does not match, which
 * is the signal to skip the post entirely.
 */
export function parseHnTitle(
  title: string,
): { company: string; role: string } | null {
  /**
   * HN's own meta-threads are not jobs.
   *
   * "Ask HN: Who is hiring? (December 2026)" matches the hiring pattern
   * perfectly and would otherwise be ingested as a company called
   * "Ask HN: Who" — a listing for an employer that does not exist.
   */
  if (/^(ask|show|tell)\s+hn/i.test(title.trim())) return null;
  // Everything before "is hiring" / "hiring", in any case.
  const match = title.match(
    /^(.+?)\s*(?:[–—-]\s*)?\bis\s+hiring\b\s*(.*)$/i,
  ) ?? title.match(/^(.+?)\s*[–—-]\s*\bhiring\b\s*(.*)$/i);

  if (!match) return null;

  const company = match[1]
    // Drop "(YC S20)", "(YC W16)" and similar batch markers.
    .replace(/\s*\((?:YC\s*)?[SWFX]?\d{2,4}\)\s*/gi, " ")
    .replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/[,–—-]+$/, "")
    .trim();

  const role = match[2]
    .replace(/^(?:an?|the)\s+/i, "")
    .replace(/[.!]+$/, "")
    .trim();

  if (!company || company.length > 60) return null;

  // A colon in the company is the signature of a prefixed meta-post
  // ("Ask HN:", "Launch HN:"), not an employer name.
  if (company.includes(":")) return null;

  // A role that is only punctuation came from a question, not a posting.
  if (role && !/[a-z]/i.test(role)) return null;

  return { company, role: role || "Open role" };
}

export const hnHiringConnector: JobConnector = {
  meta: SOURCE_META.hnhiring,

  validateBoard(boardIdentifier) {
    if (boardIdentifier.trim() !== "job") {
      return {
        ok: false,
        reason: "Hacker News exposes one job feed: use 'job'",
      };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http: HttpClient) {
    const data = await http.getJson<HnResponse>(
      `${BASE}?tags=job&hitsPerPage=5`,
    );
    const jobCount = data.hits?.length ?? 0;
    return { ok: jobCount > 0, jobCount };
  },

  async fetchJobs({
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];

    let unparsable = 0;
    let linkless = 0;

    for (let page = 0; jobs.length < limit; page++) {
      const data = await http.getJson<HnResponse>(
        `${BASE}?tags=job&hitsPerPage=${PER_PAGE}&page=${page}`,
      );

      const hits = data.hits ?? [];
      if (hits.length === 0) break;

      for (const hit of hits) {
        if (jobs.length >= limit) break;

        const title = clean(hit.title);
        if (!title) continue;

        // No link means nowhere to apply, which makes it not a listing.
        const url = clean(hit.url);
        if (!url) {
          linkless++;
          continue;
        }

        const parsed = parseHnTitle(title);
        if (!parsed) {
          // Rather than invent a company name from a title we cannot read.
          unparsable++;
          continue;
        }

        jobs.push({
          externalId: hit.objectID,
          // The employer's own posting, not an HN permalink. HN is the
          // discovery channel; the company is where you actually apply.
          externalUrl: url,
          applicationUrl: url,
          title: parsed.role,
          companyName: parsed.company,
          // HN states none of these, so none are set. The extractor will
          // find nothing, which is the honest result.
          postedAt: clean(hit.created_at),
          raw: hit,
        });
      }

      if (typeof data.nbPages === "number" && page + 1 >= data.nbPages) break;
      if (page >= 20) {
        warnings.push("Stopped paging Hacker News at 20 pages");
        break;
      }
    }

    if (unparsable > 0) {
      warnings.push(
        `Skipped ${unparsable} HN post(s) whose title did not name an employer in a readable form`,
      );
    }
    if (linkless > 0) {
      warnings.push(`Skipped ${linkless} HN post(s) with no link to apply through`);
    }

    logger.debug("hnhiring fetched", { count: jobs.length, unparsable, linkless });

    return { jobs, warnings };
  },
};
