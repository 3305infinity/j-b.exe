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
 * Lever Postings API.
 *
 * GET https://api.lever.co/v0/postings/{slug}?mode=json
 *
 * Verified against a live board. Lever is the richest of the public ATS
 * feeds: it supplies a structured `salaryRange` and an explicit
 * `workplaceType`, so neither has to be guessed.
 */

interface LeverSalary {
  min?: number;
  max?: number;
  currency?: string;
  /** e.g. "per-year-salary", "per-hour-wage". */
  interval?: string;
}

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl?: string;
  createdAt?: number;
  workplaceType?: string;
  country?: string;
  salaryRange?: LeverSalary;
  descriptionPlain?: string;
  description?: string;
  additionalPlain?: string;
  categories?: {
    commitment?: string;
    department?: string;
    location?: string;
    team?: string;
    allLocations?: string[];
  };
  lists?: { text?: string; content?: string }[];
}

const BASE = "https://api.lever.co/v0/postings";

/** "per-year-salary" -> "year". Returns undefined for anything unexpected. */
function parseInterval(interval?: string): string | undefined {
  if (!interval) return undefined;
  if (/year/i.test(interval)) return "year";
  if (/month/i.test(interval)) return "month";
  if (/week/i.test(interval)) return "week";
  if (/hour/i.test(interval)) return "hour";
  if (/day/i.test(interval)) return "day";
  return undefined;
}

function parseWorkplace(
  value?: string,
): "remote" | "hybrid" | "onsite" | undefined {
  switch (value?.toLowerCase()) {
    case "remote":
      return "remote";
    case "hybrid":
      return "hybrid";
    case "on-site":
    case "onsite":
      return "onsite";
    default:
      return undefined;
  }
}

export const leverConnector: JobConnector = {
  meta: SOURCE_META.lever,

  validateBoard(boardIdentifier) {
    if (!slugLike(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "Lever slugs are lowercase alphanumeric, e.g. the 'leverdemo' in jobs.lever.co/leverdemo",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier: string, http: HttpClient) {
    try {
      const data = await http.getJson<LeverPosting[]>(
        `${BASE}/${encodeURIComponent(boardIdentifier)}?mode=json`,
      );
      // Lever answers 200 with [] for slugs that do not exist.
      if (!Array.isArray(data) || data.length === 0) {
        return { ok: false, jobCount: 0, reason: "No postings returned" };
      }
      return { ok: true, jobCount: data.length };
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

    const data = await http.getJson<LeverPosting[]>(
      `${BASE}/${encodeURIComponent(board.boardIdentifier)}?mode=json`,
      { signal: ctx.signal },
    );

    if (!Array.isArray(data)) {
      throw new Error(
        `Lever returned a non-array payload for ${board.boardIdentifier}`,
      );
    }

    logger.debug("lever fetched", {
      board: board.boardIdentifier,
      count: data.length,
    });

    const jobs: RawJob[] = [];

    for (const post of data.slice(0, limit)) {
      if (!post.id || !post.text || !post.hostedUrl) {
        warnings.push(
          `Skipped a Lever posting missing id/text/hostedUrl on ${board.boardIdentifier}`,
        );
        continue;
      }

      // `lists` holds the requirements/benefits blocks as HTML.
      const listsHtml = (post.lists ?? [])
        .map((l) => `<h3>${l.text ?? ""}</h3>${l.content ?? ""}`)
        .join("\n");

      const html =
        [post.description, listsHtml].filter(Boolean).join("\n") || undefined;

      const salary = post.salaryRange;
      const period = parseInterval(salary?.interval);

      jobs.push({
        externalId: post.id,
        externalUrl: post.hostedUrl,
        applicationUrl: post.applyUrl ?? post.hostedUrl,
        title: post.text.trim(),
        companyName: board.companyName ?? board.boardIdentifier,
        location: clean(post.categories?.location),
        country: clean(post.country),
        workMode: parseWorkplace(post.workplaceType),
        employmentType: clean(post.categories?.commitment),
        department: clean(post.categories?.department),
        descriptionHtml: html,
        descriptionText: html
          ? htmlToText(html)
          : clean(post.descriptionPlain),
        postedAt: toIsoDate(post.createdAt),
        // Only emit salary when there is both a figure and a stated period.
        salary:
          salary && (salary.min || salary.max) && period
            ? {
                min: salary.min,
                max: salary.max,
                currency: salary.currency,
                period,
              }
            : undefined,
        raw: post,
      });
    }

    if (data.length > limit) {
      warnings.push(
        `Board ${board.boardIdentifier} returned ${data.length} postings; capped at ${limit}`,
      );
    }

    return { jobs, warnings };
  },
};
