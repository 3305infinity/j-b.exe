import { BoardNotFoundError, type HttpClient } from "@/server/ingestion/types";

/**
 * HTTP layer for connectors: a descriptive User-Agent, per-source request
 * spacing, bounded retries with exponential backoff and jitter, and a clear
 * distinction between "this board does not exist" (404, not retried) and
 * "the source is having a moment" (5xx/429, retried).
 */

export const USER_AGENT =
  process.env.INGESTION_USER_AGENT ??
  "JBFinderJobAggregator/0.1 (+https://github.com/3305infinity/j-b.exe; contact: ops@jbfinder.example)";

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly url: string,
    public readonly body?: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export class RateLimitError extends HttpError {
  constructor(
    url: string,
    status: number,
    public readonly retryAfterMs: number | null,
  ) {
    super(`Rate limited by ${url}`, status, url);
    this.name = "RateLimitError";
  }
}

/** Serialises requests for one source so calls stay `minIntervalMs` apart. */
export class RateLimiter {
  private queue: Promise<void> = Promise.resolve();
  private lastStart = 0;

  constructor(private readonly minIntervalMs: number) {}

  /** Resolves when it is this caller's turn to issue a request. */
  acquire(): Promise<void> {
    const turn = this.queue.then(async () => {
      const wait = this.lastStart + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastStart = Date.now();
    });

    // Swallow rejections so one failure cannot poison the chain.
    this.queue = turn.catch(() => undefined);
    return turn;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

export interface HttpClientOptions {
  minIntervalMs?: number;
  maxRetries?: number;
  timeoutMs?: number;
  /** Deadline for reading the body, applied after headers arrive. */
  bodyTimeoutMs?: number;
  /** Largest body to read. A job board page is nowhere near this. */
  maxBodyBytes?: number;
  /**
   * Largest body worth holding for a conditional re-request.
   *
   * Well above the biggest list this reads — Simplify's internships file
   * is 2.8MB — and well below `maxBodyBytes`, so a pathological response
   * can be read without also being retained.
   */
  conditionalMaxBytes?: number;
  headers?: Record<string, string>;
  /** Injected in tests so retry logic can be exercised without real sleeps. */
  fetchImpl?: typeof fetch;
  onRetry?: (info: {
    url: string;
    attempt: number;
    delayMs: number;
    reason: string;
  }) => void;
}

/** Retried: transient. Not retried: 4xx other than 408/429. */
function isRetryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * What a conditional request remembers between calls.
 *
 * ## Why this is in memory and not in the database
 *
 * A validator is only useful next to the body it validates. `304 Not
 * Modified` carries no body at all, so a client that remembers the ETag
 * but not the bytes has learned nothing it can use — it still has to
 * re-request without the header. Persisting the validator would
 * therefore mean persisting the response too, and these are 2.8MB JSON
 * files; that is a cache, with an invalidation story, and it needs a
 * schema change the brief rules out.
 *
 * Holding both in the worker's memory needs neither. A worker lives for
 * days and syncs every six hours, so the second and subsequent runs get
 * the benefit; a restart costs one full fetch, which is what happens
 * today anyway.
 *
 * ## Why a 304 may be served from here
 *
 * `304` means the representation is byte-identical to the one this
 * entry was built from. Returning the stored body is therefore not a
 * guess about freshness — it is what the server just said. That matters
 * for a very specific reason: the close-missing pass retires listings a
 * run did not see, so the one thing a conditional request must never do
 * is turn "unchanged" into "empty". Returning the cached body keeps the
 * run a complete picture of the list.
 */
interface ConditionalEntry {
  etag: string | null;
  lastModified: string | null;
  body: string;
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const {
    minIntervalMs = 1000,
    maxRetries = 3,
    timeoutMs = 20_000,
    bodyTimeoutMs = Number(process.env.INGESTION_BODY_TIMEOUT_MS ?? 60_000),
    maxBodyBytes = Number(process.env.INGESTION_MAX_BODY_BYTES ?? 25 * 1024 * 1024),
    conditionalMaxBytes = Number(
      process.env.INGESTION_CONDITIONAL_MAX_BYTES ?? 8 * 1024 * 1024,
    ),
    headers = {},
    fetchImpl = fetch,
    onRetry,
  } = options;

  const limiter = new RateLimiter(minIntervalMs);

  /** Per-client, so two sources never share or evict each other's entries. */
  const conditional = new Map<string, ConditionalEntry>();

  async function request(url: string, init?: RequestInit): Promise<Response> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      await limiter.acquire();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      // Caller aborts (a cancelled sync) must propagate immediately.
      const external = init?.signal;
      const onExternalAbort = () => controller.abort();
      external?.addEventListener("abort", onExternalAbort);

      try {
        /*
         * Only a GET is revalidated.
         *
         * The conditional cache is keyed by URL alone, which is sound for
         * a GET because the URL *is* the request. A POST search is not:
         * Workday sends the offset and the applied facets in the body, so
         * every page of a board is the same URL with different content.
         * Sending `If-None-Match` there would invite a 304 that means
         * "page 1 is unchanged" in answer to a request for page 7, and
         * the cached body would be returned as though it were that page.
         */
        const cacheable = (init?.method ?? "GET").toUpperCase() === "GET";
        const remembered = cacheable ? conditional.get(url) : undefined;
        const validators: Record<string, string> = {};
        if (remembered?.etag) validators["If-None-Match"] = remembered.etag;
        else if (remembered?.lastModified) {
          validators["If-Modified-Since"] = remembered.lastModified;
        }

        const response = await fetchImpl(url, {
          ...init,
          signal: controller.signal,
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "application/json",
            ...validators,
            ...headers,
            ...(init?.headers as Record<string, string> | undefined),
          },
        });

        if (response.ok) return response;

        /*
         * Not Modified is a success that happens to be in the 3xx range.
         * It reaches here only when this client sent a validator, which
         * it does only for a URL it already holds the body of — so the
         * entry is always present. Returned as a synthetic 200 so every
         * caller downstream is unaware conditional requests exist.
         *
         * Falling through to the error path instead would have turned
         * "nothing changed" into a failed sync, which is the opposite of
         * what the server said.
         */
        if (response.status === 304) {
          const cached = conditional.get(url);
          if (cached) {
            return new Response(cached.body, {
              status: 200,
              headers: { "x-jbf-conditional": "not-modified" },
            });
          }
          // No entry means we sent no validator, so a 304 is the server
          // misbehaving rather than an answer we can use.
          throw new HttpError(
            `HTTP 304 from ${url} without a conditional request`,
            304,
            url,
          );
        }

        // A missing board is a permanent answer, not a transient failure.
        if (response.status === 404) {
          throw new BoardNotFoundError(url);
        }

        if (response.status === 429) {
          const retryAfter = parseRetryAfter(
            response.headers.get("retry-after"),
          );
          lastError = new RateLimitError(url, 429, retryAfter);
          if (attempt < maxRetries) {
            const delay = retryAfter ?? backoff(attempt);
            onRetry?.({ url, attempt, delayMs: delay, reason: "429" });
            await sleep(delay);
            continue;
          }
          throw lastError;
        }

        const body = await response.text().catch(() => "");
        const error = new HttpError(
          `HTTP ${response.status} from ${url}`,
          response.status,
          url,
          body.slice(0, 500),
        );

        if (isRetryable(response.status) && attempt < maxRetries) {
          lastError = error;
          const delay = backoff(attempt);
          onRetry?.({
            url,
            attempt,
            delayMs: delay,
            reason: String(response.status),
          });
          await sleep(delay);
          continue;
        }

        throw error;
      } catch (error) {
        if (error instanceof BoardNotFoundError) throw error;
        if (error instanceof HttpError && !isRetryable(error.status)) throw error;

        lastError = error;

        // Network error or timeout — retry unless we are out of attempts.
        if (attempt < maxRetries) {
          const delay = backoff(attempt);
          onRetry?.({
            url,
            attempt,
            delayMs: delay,
            reason: error instanceof Error ? error.name : "unknown",
          });
          await sleep(delay);
          continue;
        }
        throw error;
      } finally {
        clearTimeout(timer);
        external?.removeEventListener("abort", onExternalAbort);
      }
    }

    throw lastError ?? new Error(`Request failed: ${url}`);
  }

  /**
   * Read a body under a deadline and a size cap.
   *
   * The timeout above stops applying the moment headers arrive: the
   * `AbortController` is wired to the request, and `request()` clears its
   * timer in `finally` before the caller ever touches `.json()`. So a
   * server that answers `200 OK` promptly and then sends the body one
   * byte at a time held a sync open indefinitely — which is what a
   * twenty-hour "hang" on a healthy-looking source actually was. No
   * amount of retry logic helps, because the request never fails.
   *
   * The cap is the second half of the same problem: a body with no end is
   * a body with no size, and reading it to completion is how a worker
   * runs out of memory instead.
   */
  async function readBody(response: Response, url: string): Promise<string> {
    const reader = response.body?.getReader();
    if (!reader) return "";

    const chunks: Uint8Array[] = [];
    let size = 0;

    const deadline = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => {
        void reader.cancel().catch(() => undefined);
        reject(new Error(`Timed out reading the body of ${url}`));
      }, bodyTimeoutMs);
      // Unref so a pending timer cannot keep a finished process alive.
      (timer as unknown as { unref?: () => void }).unref?.();
    });

    const pump = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        size += value.length;
        if (size > maxBodyBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error(
            `Response from ${url} exceeded ${maxBodyBytes} bytes`,
          );
        }
        chunks.push(value);
      }

      return Buffer.concat(chunks).toString("utf8");
    })();

    return Promise.race([pump, deadline]);
  }

  /**
   * Read the body, and remember it against its validator.
   *
   * Only bodies small enough to be worth holding are kept, and only when
   * the server offered a validator — without one the entry could never
   * produce a 304 and would be memory spent for nothing. A body served
   * *from* the cache is not re-stored: it is already there, and the 304
   * carried no new validator to update it with.
   */
  async function readAndRemember(
    response: Response,
    url: string,
    cacheable = true,
  ): Promise<string> {
    const body = await readBody(response, url);

    // A POST reply is one page of a search, not the representation of
    // this URL, so it is never stored against it.
    if (!cacheable) return body;

    if (response.headers.get("x-jbf-conditional") === "not-modified") {
      return body;
    }

    const etag = response.headers.get("etag");
    const lastModified = response.headers.get("last-modified");
    if (!etag && !lastModified) {
      // Nothing to revalidate with later; drop any entry we held so a
      // server that stops sending validators does not pin a stale body.
      conditional.delete(url);
      return body;
    }

    if (body.length <= conditionalMaxBytes) {
      conditional.set(url, { etag, lastModified, body });
    } else {
      conditional.delete(url);
    }

    return body;
  }

  return {
    async getJson<T>(url: string, init?: RequestInit): Promise<T> {
      const response = await request(url, init);
      return JSON.parse(await readAndRemember(response, url)) as T;
    },
    async getText(url: string, init?: RequestInit): Promise<string> {
      const response = await request(url, init);
      return readAndRemember(response, url);
    },
    async postJson<T>(
      url: string,
      body: unknown,
      init?: RequestInit,
    ): Promise<T> {
      const response = await request(url, {
        ...init,
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(init?.headers as Record<string, string> | undefined),
        },
      });
      return JSON.parse(await readAndRemember(response, url, false)) as T;
    },
  };
}

/** Exponential backoff with jitter, so retries don't synchronise. */
export function backoff(attempt: number, baseMs = 500, capMs = 15_000): number {
  const exponential = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.round(exponential / 2 + Math.random() * (exponential / 2));
}
