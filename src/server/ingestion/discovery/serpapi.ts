import { SOURCE_META } from "@/lib/sources/catalog";
import { detectAts } from "@/server/ingestion/discovery/ats-detect";
import { createSafeHttpClient } from "@/server/net/safe-http-client";
import type {
  ConnectorResult,
  HttpClient,
  JobConnector,
} from "@/server/ingestion/types";

/**
 * SerpApi — company discovery, not listing harvesting.
 *
 * This connector never produces jobs. It searches for career pages, detects
 * which ATS each uses, and records a DiscoveredCompany lead. Listings are
 * then fetched from the company's own ATS by the normal connectors, which is
 * both more reliable and the only defensible use of a search API's output.
 *
 * Requires SERPAPI_KEY.
 */

interface SerpOrganicResult {
  position?: number;
  title?: string;
  link?: string;
  snippet?: string;
  displayed_link?: string;
}

interface SerpResponse {
  organic_results?: SerpOrganicResult[];
  error?: string;
}

/** Search dorks that surface ATS-hosted boards directly. */
export const DISCOVERY_QUERIES = [
  'site:boards.greenhouse.io "software engineer"',
  "site:job-boards.greenhouse.io intern",
  'site:jobs.lever.co "engineering"',
  'site:jobs.ashbyhq.com "engineer"',
  'site:apply.workable.com "engineer"',
  'site:recruitee.com "developer"',
  'site:jobs.smartrecruiters.com "engineer"',
];

export interface DiscoveredLead {
  name: string;
  careersUrl: string;
  domain?: string;
  detectedAts?: string;
  detectedBoardId?: string;
  confidence: number;
  evidence: string;
}

export function isSerpApiConfigured(): boolean {
  return Boolean(process.env.SERPAPI_KEY);
}

/** The board's own landing page, which is what gets registered. */
export function boardHomeUrl(sourceId: string, board: string): string {
  switch (sourceId) {
    case "greenhouse":
      return `https://job-boards.greenhouse.io/${board}`;
    case "lever":
      return `https://jobs.lever.co/${board}`;
    case "ashby":
      return `https://jobs.ashbyhq.com/${board}`;
    case "workable":
      return `https://apply.workable.com/${board}`;
    case "recruitee":
      return `https://${board}.recruitee.com`;
    case "smartrecruiters":
      return `https://jobs.smartrecruiters.com/${board}`;
    default:
      return board;
  }
}

function safeHost(url: string): string | undefined {
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

/**
 * Runs the discovery queries and returns company leads.
 *
 * Exposed separately from the connector so the discovery job can call it
 * without pretending to be a listing fetch.
 */
export async function discoverCompanies(options: {
  http: HttpClient;
  queries?: string[];
  perQuery?: number;
  signal?: AbortSignal;
}): Promise<{ leads: DiscoveredLead[]; warnings: string[] }> {
  const { http, queries = DISCOVERY_QUERIES, perQuery = 20, signal } = options;

  /*
   * `http` talks to SerpAPI, whose host we chose. `pageHttp` fetches the
   * result links, which we did not — anyone who can rank a page in a
   * search result can decide what URL this server requests. That one goes
   * through the SSRF guard.
   */
  const pageHttp = createSafeHttpClient();

  const warnings: string[] = [];
  const leads = new Map<string, DiscoveredLead>();

  const key = process.env.SERPAPI_KEY;
  if (!key) {
    throw new Error(
      "SERPAPI_KEY is not set. Company discovery via SerpApi is unavailable.",
    );
  }

  for (const query of queries) {
    if (signal?.aborted) break;

    const url =
      "https://serpapi.com/search.json?engine=google" +
      `&q=${encodeURIComponent(query)}` +
      `&num=${perQuery}` +
      `&api_key=${encodeURIComponent(key)}`;

    let data: SerpResponse;
    try {
      data = await http.getJson<SerpResponse>(url, { signal });
    } catch (error) {
      warnings.push(
        `Query failed (${query}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      continue;
    }

    if (data.error) {
      warnings.push(`SerpApi error for "${query}": ${data.error}`);
      continue;
    }

    for (const result of data.organic_results ?? []) {
      if (!result.link) continue;

      // A result link pointing somewhere internal is skipped, not fatal:
      // one poisoned search result must not end the sweep.
      let detection;
      try {
        detection = await detectAts(result.link, pageHttp);
      } catch {
        continue;
      }
      if (!detection) continue;

      // Key on the board, not the URL — many job URLs map to one board.
      const dedupeKey = `${detection.sourceId}:${detection.boardIdentifier}`;
      if (leads.has(dedupeKey)) continue;

      leads.set(dedupeKey, {
        // The board identifier is a better company name than a job title.
        name: detection.boardIdentifier,
        careersUrl: boardHomeUrl(detection.sourceId, detection.boardIdentifier),
        domain: safeHost(result.link),
        detectedAts: detection.sourceId,
        detectedBoardId: detection.boardIdentifier,
        confidence: detection.confidence,
        evidence: `${detection.evidence} (via SerpApi query: ${query})`,
      });
    }
  }

  return { leads: [...leads.values()], warnings };
}

export const serpApiDiscoveryConnector: JobConnector = {
  meta: SOURCE_META.serpapi,

  validateBoard() {
    return {
      ok: false,
      reason:
        "SerpApi is a discovery source and has no boards. Run the company-discovery job instead.",
    };
  },

  async fetchJobs(): Promise<ConnectorResult> {
    // Discovery must never produce listings — search snippets are not jobs,
    // and republishing them would be both wrong and a licence violation.
    throw new Error(
      "SerpApi is a discovery source: it registers company boards, it does not return listings. Use discoverCompanies().",
    );
  },
};
