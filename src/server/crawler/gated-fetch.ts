import {
  authorize,
  AuthorizationError,
  type AccessMethod,
} from "@/server/crawler/authorization";
import { CrawlTracker } from "@/server/crawler/completeness";
import {
  crawlFetch,
  MemoryConditionalStore,
  redact,
  type ConditionalStore,
} from "@/server/crawler/fetcher";
import { countStatus, newMetrics, type CrawlMetrics } from "@/server/crawler/metrics";

/**
 * Bridges the Gate 2 crawler into the existing ingestion pipeline.
 *
 * `runSync` already accepts a `fetchImpl`, and hands it to the HTTP client
 * every connector uses. So routing the whole of ingestion through the
 * authorization gate needs no change to any connector at all: it is one
 * function, injected at the top. Greenhouse, Lever, NSP and FSSAI get the
 * gate, redirect re-validation, per-domain politeness and conditional
 * requests without knowing they exist, and deduplication, lifecycle and
 * the canonical models stay exactly as they were.
 *
 * ## Retries live in exactly one layer
 *
 * The HTTP client `runSync` builds already retries three times with
 * backoff and honours Retry-After. `crawlFetch` can do the same. Letting
 * both would mean up to nine attempts at a struggling server, which is
 * the nested-retry mistake this project already fixed once in the
 * database layer. So the bridge sets `maxRetries: 0` and leaves retrying
 * to the outer client. Gate 2 keeps what only it can do — deciding
 * whether the fetch is permitted, re-authorizing each redirect hop, and
 * holding the per-domain interval.
 *
 * ## A refusal must never look like an empty page
 *
 * This is the whole reason the bridge is careful. A connector that
 * receives an empty body reports zero listings, and zero listings is what
 * retires live opportunities. So denials and transient failures are
 * thrown, never returned as an empty `Response`; only a genuine 404
 * becomes a response, because the existing client turns that into
 * `BoardNotFoundError`, which the pipeline already understands as a real
 * answer rather than a gap.
 */

export class CrawlDeniedError extends Error {
  constructor(
    readonly sourceId: string,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "CrawlDeniedError";
  }
}

export interface GatedFetch {
  fetchImpl: typeof fetch;
  tracker: CrawlTracker;
  metrics: CrawlMetrics;
  conditional: ConditionalStore;
}

export interface GatedFetchOptions {
  method?: AccessMethod;
  conditional?: ConditionalStore;
  signal?: AbortSignal;
  onLog?: (message: string, detail?: unknown) => void;
}

/**
 * Build a `fetchImpl` that every request from one source passes through.
 *
 * The returned tracker accumulates the evidence for whether the crawl was
 * complete; the caller must consult it before letting the run close
 * anything.
 */
export function createGatedFetch(
  sourceId: string,
  options: GatedFetchOptions = {},
): GatedFetch {
  const {
    method = "public-api",
    conditional = new MemoryConditionalStore(),
    signal,
    onLog,
  } = options;

  const tracker = new CrawlTracker(sourceId);
  const metrics = newMetrics(sourceId);

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    metrics.pagesDiscovered++;
    tracker.expect(url);

    let grant;
    try {
      grant = authorize(sourceId, url, method);
    } catch (error) {
      if (error instanceof AuthorizationError) {
        metrics.authorizationDenials++;
        metrics.pagesDenied++;
        tracker.deniedBy(url, error.message);
        onLog?.(`Authorization denied: ${redact(url)}`, { reason: error.reason });
        /*
         * Thrown, not returned. An empty response here would be read by
         * the connector as "this board has no jobs".
         */
        throw new CrawlDeniedError(sourceId, error.reason, error.message);
      }
      throw error;
    }

    const outcome = await crawlFetch(grant, {
      conditional,
      // See the header: the outer client owns retrying.
      maxRetries: 0,
      signal: init?.signal ?? signal,
      onEvent: (e) => {
        if (e.kind === "retry") metrics.retries++;
      },
    });

    switch (outcome.status) {
      case "ok": {
        metrics.pagesFetched++;
        metrics.totalFetchMs += outcome.durationMs;
        countStatus(metrics, outcome.httpStatus);
        tracker.succeeded(url, outcome.truncated);
        if (outcome.truncated) {
          onLog?.(`Response truncated at the size cap: ${redact(url)}`);
        }
        return new Response(outcome.body, {
          status: outcome.httpStatus,
          headers: outcome.headers,
        });
      }

      case "not-modified": {
        metrics.pagesNotModified++;
        countStatus(metrics, 304);
        tracker.notModified(url);
        /*
         * The connector asked for content and the server said "unchanged".
         * There is no body to give it, and an empty one would read as an
         * emptied board — so this is surfaced as a 304 for the caller to
         * handle, which the pipeline treats as no change rather than loss.
         */
        return new Response(null, { status: 304 });
      }

      case "permanent": {
        countStatus(metrics, outcome.httpStatus ?? "permanent");
        if (outcome.httpStatus === 404 || outcome.httpStatus === 410) {
          // A real answer: the board is gone. Settles the obligation.
          tracker.gone(url);
          return new Response("", { status: outcome.httpStatus });
        }
        metrics.pagesFailed++;
        tracker.failed_(url, outcome.detail);
        throw new Error(`Permanent fetch failure for ${redact(url)}: ${outcome.detail}`);
      }

      case "denied": {
        metrics.pagesDenied++;
        metrics.authorizationDenials++;
        countStatus(metrics, "denied");
        tracker.deniedBy(url, outcome.detail);
        throw new CrawlDeniedError(sourceId, outcome.reason, outcome.detail);
      }

      case "transient":
      default: {
        metrics.pagesFailed++;
        countStatus(metrics, outcome.httpStatus ?? "transient");
        tracker.failed_(url, outcome.detail);
        // Thrown so the outer client may retry it; still never empty.
        throw new Error(`Transient fetch failure for ${redact(url)}: ${outcome.detail}`);
      }
    }
  }) as unknown as typeof fetch;

  return { fetchImpl, tracker, metrics, conditional };
}
