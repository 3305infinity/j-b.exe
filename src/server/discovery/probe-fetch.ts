import { createHttpClient } from "@/server/ingestion/http";
import { assertFetchableUrl } from "@/server/net/ip-rules";
import type { HttpClient } from "@/server/ingestion/types";

/**
 * The client careers *discovery* uses, as distinct from careers crawling.
 *
 * ## Why this is not the Gate 2 gate
 *
 * The gate answers "may this source be fetched", from a policy carrying
 * the evidence for that permission. Discovery is the step that *gathers*
 * that evidence: it reads a company's homepage to confirm the domain is
 * theirs, its robots.txt to see what it disallows, and its careers page
 * to see whether it publishes anything for machines. None of that can
 * require a policy, because the policy is the output.
 *
 * Which is exactly the order Gate 4 states for the pipeline: discovery,
 * then authorization, then the gated fetch. Everything downstream of
 * approval — every fetch that actually collects listings — goes through
 * the gate, and the careers connector builds its own so no caller can
 * skip it.
 *
 * ## So discovery is bounded instead
 *
 * Permission is not what constrains this client; restraint is. It reads
 * a handful of pages per company, slowly, from public addresses only,
 * and it stops when robots.txt says to. The budget is hard: when it is
 * spent the client refuses, so a bug cannot turn a look into a crawl.
 */

export class ProbeBudgetError extends Error {
  constructor(readonly budget: number) {
    super(
      `Discovery budget of ${budget} request(s) is spent. Discovery looks at a handful of pages per company; collecting listings is the crawler's job, behind the authorization gate.`,
    );
    this.name = "ProbeBudgetError";
  }
}

export interface ProbeClientOptions {
  /** Hard cap on requests for the whole probe. */
  budget?: number;
  /** Gap between requests to the same company. Slow on purpose. */
  minIntervalMs?: number;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  onRequest?: (url: string) => void;
}

export interface ProbeClient {
  http: HttpClient;
  /** Requests made so far. */
  used(): number;
}

/**
 * How many pages one company's discovery may cost.
 *
 * A homepage, a robots.txt, eight careers paths, two careers subdomains,
 * a few sitemaps and one sample posting. Set from what the discovery
 * actually needs rather than rounded up, so that overrunning it means a
 * bug rather than a busy site.
 */
export const DEFAULT_PROBE_BUDGET = 24;

export function createProbeClient(
  options: ProbeClientOptions = {},
): ProbeClient {
  const {
    budget = DEFAULT_PROBE_BUDGET,
    minIntervalMs = 3000,
    fetchImpl = fetch,
    onRequest,
  } = options;

  let used = 0;

  const guarded = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();

    if (used >= budget) throw new ProbeBudgetError(budget);
    used++;

    // Never an internal address, a redirect target included.
    assertFetchableUrl(url);
    onRequest?.(url);

    return fetchImpl(url, { ...init, redirect: "follow" });
  }) as unknown as typeof fetch;

  return {
    http: createHttpClient({
      minIntervalMs,
      // One attempt. A company site that does not answer is a company we
      // have not confirmed, which is a perfectly good discovery result.
      maxRetries: 0,
      timeoutMs: 15_000,
      maxBodyBytes: 4_000_000,
      fetchImpl: guarded,
    }),
    used: () => used,
  };
}
