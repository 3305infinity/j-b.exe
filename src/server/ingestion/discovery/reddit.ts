import { SOURCE_META } from "@/lib/sources/catalog";
import { detectAts } from "@/server/ingestion/discovery/ats-detect";
import { createSafeHttpClient } from "@/server/net/safe-http-client";
import type {
  ConnectorResult,
  HttpClient,
  JobConnector,
} from "@/server/ingestion/types";

/**
 * Reddit — lead discovery from permitted hiring threads.
 *
 * Scope is deliberately narrow. Reddit's terms restrict redistribution of
 * user content, so this never republishes a post as a listing. It reads
 * permitted threads, extracts outbound links, and keeps only those that
 * resolve to a real ATS board — which is then ingested from the employer's
 * own board, where the canonical posting lives.
 *
 * Requires REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET (OAuth client
 * credentials) and a descriptive User-Agent, both of which Reddit mandates.
 */

interface RedditListing {
  data?: {
    children?: {
      data?: {
        id?: string;
        title?: string;
        selftext?: string;
        url?: string;
        permalink?: string;
        created_utc?: number;
        subreddit?: string;
      };
    }[];
  };
}

/** Subreddits whose rules permit hiring posts. */
export const DEFAULT_SUBREDDITS = [
  "forhire",
  "hiring",
  "jobbit",
  "remotejs",
];

export function isRedditConfigured(): boolean {
  return Boolean(
    process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET,
  );
}

/** Client-credentials token. Reddit rejects requests without a real UA. */
export async function getRedditToken(
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const id = process.env.REDDIT_CLIENT_ID;
  const secret = process.env.REDDIT_CLIENT_SECRET;

  if (!id || !secret) {
    throw new Error(
      "REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET are required for Reddit discovery.",
    );
  }

  const credentials = Buffer.from(`${id}:${secret}`).toString("base64");

  const response = await fetchImpl(
    "https://www.reddit.com/api/v1/access_token",
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent":
          process.env.INGESTION_USER_AGENT ?? "JBFinderJobAggregator/0.1",
      },
      body: "grant_type=client_credentials",
    },
  );

  if (!response.ok) {
    throw new Error(`Reddit auth failed: HTTP ${response.status}`);
  }

  const json = (await response.json()) as { access_token?: string };
  if (!json.access_token) throw new Error("Reddit returned no access_token");
  return json.access_token;
}

export interface RedditLead {
  careersUrl: string;
  detectedAts: string;
  detectedBoardId: string;
  confidence: number;
  evidence: string;
}

/**
 * Scans recent posts for links that resolve to an ATS board.
 *
 * Post titles and bodies are used only to find links; neither is stored as
 * listing content.
 */
export async function discoverFromReddit(options: {
  http: HttpClient;
  token: string;
  subreddits?: string[];
  limit?: number;
  signal?: AbortSignal;
}): Promise<{ leads: RedditLead[]; warnings: string[] }> {
  /*
   * `http` talks to Reddit's API. `pageHttp` fetches links lifted out of
   * post bodies — which is to say, URLs chosen by whoever wrote the post.
   * Fetching those with an unguarded client meant anyone with a Reddit
   * account could aim this server at its own metadata service by writing a
   * comment. That one goes through the SSRF guard.
   */
  const pageHttp = createSafeHttpClient();

  const {
    http,
    token,
    subreddits = DEFAULT_SUBREDDITS,
    limit = 50,
    signal,
  } = options;

  const warnings: string[] = [];
  const leads = new Map<string, RedditLead>();

  for (const subreddit of subreddits) {
    if (signal?.aborted) break;

    try {
      const data = await http.getJson<RedditListing>(
        `https://oauth.reddit.com/r/${encodeURIComponent(subreddit)}/new?limit=${limit}`,
        { headers: { Authorization: `Bearer ${token}` }, signal },
      );

      for (const child of data.data?.children ?? []) {
        const post = child.data;
        if (!post) continue;

        // Links only — never the post text itself.
        const candidates = [
          post.url,
          ...(post.selftext?.match(/https?:\/\/[^\s)\]]+/g) ?? []),
        ].filter((u): u is string => Boolean(u));

        for (const candidate of candidates) {
          // A link in a post pointing somewhere internal is skipped, not
          // fatal: anyone can write one, and the sweep must survive it.
          let detection;
          try {
            detection = await detectAts(candidate, pageHttp);
          } catch {
            continue;
          }
          if (!detection) continue;

          const key = `${detection.sourceId}:${detection.boardIdentifier}`;
          if (leads.has(key)) continue;

          leads.set(key, {
            careersUrl: candidate,
            detectedAts: detection.sourceId,
            detectedBoardId: detection.boardIdentifier,
            confidence: detection.confidence,
            evidence: `Linked from r/${subreddit} post ${post.id ?? "?"}`,
          });
        }
      }
    } catch (error) {
      warnings.push(
        `r/${subreddit} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return { leads: [...leads.values()], warnings };
}

export const redditDiscoveryConnector: JobConnector = {
  meta: SOURCE_META.reddit,

  validateBoard() {
    return {
      ok: false,
      reason:
        "Reddit is a discovery source and has no boards. Run the company-discovery job instead.",
    };
  },

  async fetchJobs(): Promise<ConnectorResult> {
    throw new Error(
      "Reddit is a discovery source: it finds employer board links, it does not republish posts as listings. Use discoverFromReddit().",
    );
  },
};
