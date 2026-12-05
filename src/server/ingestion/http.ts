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

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const {
    minIntervalMs = 1000,
    maxRetries = 3,
    timeoutMs = 20_000,
    headers = {},
    fetchImpl = fetch,
    onRetry,
  } = options;

  const limiter = new RateLimiter(minIntervalMs);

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
        const response = await fetchImpl(url, {
          ...init,
          signal: controller.signal,
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "application/json",
            ...headers,
            ...(init?.headers as Record<string, string> | undefined),
          },
        });

        if (response.ok) return response;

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

  return {
    async getJson<T>(url: string, init?: RequestInit): Promise<T> {
      const response = await request(url, init);
      return (await response.json()) as T;
    },
    async getText(url: string, init?: RequestInit): Promise<string> {
      const response = await request(url, init);
      return response.text();
    },
  };
}

/** Exponential backoff with jitter, so retries don't synchronise. */
export function backoff(attempt: number, baseMs = 500, capMs = 15_000): number {
  const exponential = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.round(exponential / 2 + Math.random() * (exponential / 2));
}
