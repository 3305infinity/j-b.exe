import { SOURCE_META } from "@/lib/sources/catalog";
import { htmlToText, slugLike } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Greenhouse Job Board API.
 *
 * GET https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true
 *
 * Verified against a live board. Greenhouse returns `content` as
 * HTML-escaped HTML, and gives `updated_at` / `first_published` but no
 * closing date — so `deadline` is never set here.
 */

interface GreenhouseJob {
  id: number;
  title: string;
  updated_at?: string;
  first_published?: string;
  absolute_url: string;
  content?: string;
  location?: { name?: string };
  offices?: { name?: string; location?: string }[];
  departments?: { name?: string }[];
  metadata?: { name?: string; value?: unknown }[];
}

interface GreenhouseResponse {
  jobs?: GreenhouseJob[];
  meta?: { total?: number };
}

const BASE = "https://boards-api.greenhouse.io/v1/boards";

export const greenhouseConnector: JobConnector = {
  meta: SOURCE_META.greenhouse,

  validateBoard(boardIdentifier) {
    if (!slugLike(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "Greenhouse board tokens are lowercase alphanumeric, e.g. the 'vercel' in boards.greenhouse.io/vercel",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier: string, http: HttpClient) {
    try {
      const data = await http.getJson<GreenhouseResponse>(
        `${BASE}/${encodeURIComponent(boardIdentifier)}/jobs?content=false`,
      );
      return { ok: true, jobCount: data.jobs?.length ?? 0 };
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

    const url = `${BASE}/${encodeURIComponent(board.boardIdentifier)}/jobs?content=true`;
    const data = await http.getJson<GreenhouseResponse>(url, {
      signal: ctx.signal,
    });

    const raw = data.jobs ?? [];
    logger.debug("greenhouse fetched", {
      board: board.boardIdentifier,
      count: raw.length,
    });

    const jobs: RawJob[] = [];

    for (const job of raw.slice(0, limit)) {
      if (!job.id || !job.title || !job.absolute_url) {
        warnings.push(
          `Skipped a Greenhouse posting missing id/title/url on board ${board.boardIdentifier}`,
        );
        continue;
      }

      // Greenhouse double-escapes the HTML content.
      const html = job.content ? decodeEntities(job.content) : undefined;

      const office = job.offices?.[0];
      const location =
        job.location?.name?.trim() || office?.name?.trim() || undefined;

      jobs.push({
        externalId: String(job.id),
        externalUrl: job.absolute_url,
        // Greenhouse's board URL is the apply page.
        applicationUrl: job.absolute_url,
        title: job.title.trim(),
        companyName: board.companyName ?? board.boardIdentifier,
        location,
        country: parseCountry(office?.location),
        department: job.departments?.[0]?.name?.trim() || undefined,
        descriptionHtml: html,
        descriptionText: html ? htmlToText(html) : undefined,
        postedAt: toIso(job.first_published ?? job.updated_at),
        // No deadline field exists in this API — deliberately left unset.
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

/** Greenhouse escapes its HTML payload; unescape the handful that matter. */
function decodeEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

/** Offices give "Berlin, Berlin, Germany" — the last part is the country. */
function parseCountry(officeLocation?: string): string | undefined {
  if (!officeLocation) return undefined;
  const parts = officeLocation.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : undefined;
}

function toIso(value?: string): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}
