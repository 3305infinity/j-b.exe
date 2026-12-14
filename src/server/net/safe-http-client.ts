import "server-only";

import type { HttpClient } from "@/server/ingestion/types";
import { safeFetch } from "@/server/net/safe-fetch";
import { HttpError, USER_AGENT } from "@/server/ingestion/http";

/**
 * The connector `HttpClient` interface, backed by `safeFetch`.
 *
 * Lets a code path that already takes an `HttpClient` be made SSRF-safe by
 * swapping the instance rather than by rewriting it. Used for the one
 * fetch in the system whose URL a person typed: the careers page handed to
 * ATS discovery.
 *
 * Deliberately has no retries. The regular client retries because a job
 * board having a bad minute should not fail a sync of forty boards; a
 * single interactive discovery request has a human waiting on it, and
 * retrying a URL that was refused for pointing at the metadata service
 * just refuses it three more times.
 */
export function createSafeHttpClient(
  options: { timeoutMs?: number; maxBytes?: number } = {},
): HttpClient {
  const { timeoutMs = 15_000, maxBytes = 2 * 1024 * 1024 } = options;

  async function get(url: string, init?: RequestInit): Promise<string> {
    const response = await safeFetch(url, {
      method: "GET",
      timeoutMs,
      maxBytes,
      headers: {
        "user-agent": USER_AGENT,
        accept: "application/json",
        ...(init?.headers as Record<string, string> | undefined),
      },
    });

    if (response.status < 200 || response.status >= 300) {
      throw new HttpError(
        `HTTP ${response.status} from ${response.url}`,
        response.status,
        response.url,
        response.body.slice(0, 500),
      );
    }

    return response.body;
  }

  return {
    async getJson<T>(url: string, init?: RequestInit): Promise<T> {
      return JSON.parse(await get(url, init)) as T;
    },
    getText: get,
  };
}
