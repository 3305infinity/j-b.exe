import {
  AuthorizationError,
  regrant,
  type AccessMethod,
  type FetchGrant,
} from "@/server/crawler/authorization";
import { authorize } from "@/server/crawler/authorization";

/**
 * The shared polite fetcher.
 *
 * Everything the crawler fetches comes through here, and the only way in
 * is a `FetchGrant` — which only the authorization gate can mint. There
 * is no `url: string` overload on purpose: a connector that wants to
 * fetch has to ask the gate first, and the type system makes that the
 * only spelling available.
 *
 * ## The four things this gets right that a bare `fetch` does not
 *
 * **Redirects are followed by hand.** `fetch` with `redirect: "follow"`
 * will happily carry an approved request to an unapproved host, which
 * would turn the gate into a formality — a single open redirect on an
 * approved domain is enough. So redirects are taken one hop at a time and
 * every hop is re-authorized, including its SSRF checks.
 *
 * **A refusal is never an empty success.** Every outcome is a tagged
 * result: `ok`, `not-modified`, `denied`, `transient`, `permanent`. The
 * caller cannot accidentally read a blocked fetch as "the source returned
 * nothing", which is the mistake that closes live listings.
 *
 * **Limits are per domain, not per client.** Two connectors pointed at
 * the same host used to get a rate limiter each. The limiter here is keyed
 * on hostname and shared process-wide, so politeness is a property of the
 * host being polite to.
 *
 * **Conditional requests are the default.** ETag and Last-Modified are
 * remembered per URL and replayed, so a re-crawl of an unchanged page
 * costs a 304 and no body.
 *
 * What it will never do: rotate proxies, solve CAPTCHAs, automate logins,
 * spoof fingerprints or otherwise work around a site saying no.
 */

export const CRAWLER_USER_AGENT =
  "JBFinderBot/1.0 (+opportunity indexer; respects robots and terms)";

export type FetchOutcome =
  | {
      status: "ok";
      httpStatus: number;
      body: string;
      url: string;
      headers: Headers;
      durationMs: number;
      redirects: number;
      truncated: boolean;
    }
  | { status: "not-modified"; httpStatus: 304; url: string; durationMs: number }
  | { status: "denied"; reason: string; url: string; detail: string }
  /** Worth trying again later. Never treated as "the page is gone". */
  | { status: "transient"; httpStatus?: number; url: string; detail: string; retryAfterMs?: number }
  /** A definitive answer: 404, 410, or a body we cannot use. */
  | { status: "permanent"; httpStatus?: number; url: string; detail: string };

export interface ConditionalState {
  etag?: string;
  lastModified?: string;
}

/** Remembers ETag/Last-Modified between crawls. */
export interface ConditionalStore {
  get(url: string): ConditionalState | undefined;
  set(url: string, state: ConditionalState): void;
}

export class MemoryConditionalStore implements ConditionalStore {
  private readonly map = new Map<string, ConditionalState>();
  get(url: string) {
    return this.map.get(url);
  }
  set(url: string, state: ConditionalState) {
    this.map.set(url, state);
  }
  get size() {
    return this.map.size;
  }
}

/* ------------------------------------------------------------------ *
 * Per-domain politeness
 * ------------------------------------------------------------------ */

interface DomainState {
  nextFreeAt: number;
  active: number;
  /** Consecutive failures, for the circuit breaker. */
  failures: number;
  openUntil: number;
}

const domains = new Map<string, DomainState>();

function stateFor(host: string): DomainState {
  let s = domains.get(host);
  if (!s) {
    s = { nextFreeAt: 0, active: 0, failures: 0, openUntil: 0 };
    domains.set(host, s);
  }
  return s;
}

/** Visible to tests and the dashboard; never carries URLs or secrets. */
export function domainStats(): {
  host: string;
  active: number;
  failures: number;
  circuitOpen: boolean;
}[] {
  const now = Date.now();
  return [...domains.entries()].map(([host, s]) => ({
    host,
    active: s.active,
    failures: s.failures,
    circuitOpen: s.openUntil > now,
  }));
}

export function resetDomainState(): void {
  domains.clear();
}

/**
 * How many consecutive failures open the breaker, and for how long.
 *
 * A host that has refused us five times in a row is not going to be
 * persuaded by a sixth attempt in the same minute, and continuing to
 * knock is exactly the behaviour that gets a crawler blocked.
 */
const BREAKER_THRESHOLD = 5;
const BREAKER_COOLDOWN_MS = 5 * 60_000;

const sleep = (ms: number) =>
  ms <= 0 ? Promise.resolve() : new Promise((r) => setTimeout(r, ms));

/** Exponential backoff with jitter, bounded. */
export function crawlBackoff(attempt: number, baseMs = 500, capMs = 30_000): number {
  const raw = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.round(raw * (0.8 + Math.random() * 0.4));
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** Query strings can carry tokens; logs get the path only. */
export function redact(url: string | URL): string {
  try {
    const u = typeof url === "string" ? new URL(url) : url;
    return `${u.origin}${u.pathname}${u.search ? "?…" : ""}`;
  } catch {
    return "[unparseable url]";
  }
}

export interface CrawlFetchOptions {
  fetchImpl?: typeof fetch;
  conditional?: ConditionalStore;
  maxRetries?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  /** Overrides the policy's own limit, downward only. */
  maxBodyBytes?: number;
  accept?: string;
  /** Injected in tests so backoff does not cost real seconds. */
  sleepImpl?: (ms: number) => Promise<void>;
  onEvent?: (event: CrawlEvent) => void;
}

export interface CrawlEvent {
  kind: "attempt" | "retry" | "redirect" | "denied" | "breaker";
  url: string;
  detail?: string;
  attempt?: number;
  delayMs?: number;
}

/**
 * Fetch one URL under its source's policy.
 *
 * Takes a grant, not a URL — see the file header.
 */
export async function crawlFetch(
  grant: FetchGrant,
  options: CrawlFetchOptions = {},
): Promise<FetchOutcome> {
  const {
    fetchImpl = fetch,
    conditional,
    maxRetries = 2,
    maxRedirects = 5,
    signal,
    accept,
    sleepImpl = sleep,
    onEvent,
  } = options;

  const policy = grant.policy;
  const maxBodyBytes = Math.min(
    options.maxBodyBytes ?? policy.maxBodyBytes,
    policy.maxBodyBytes,
  );

  let current = grant;
  let redirects = 0;
  const started = Date.now();

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const host = current.url.hostname;
    const state = stateFor(host);

    if (state.openUntil > Date.now()) {
      onEvent?.({ kind: "breaker", url: redact(current.url) });
      return {
        status: "transient",
        url: current.url.toString(),
        detail: `Circuit open for ${host} after ${state.failures} consecutive failures.`,
        retryAfterMs: state.openUntil - Date.now(),
      };
    }

    /* ---------------------- per-domain politeness ---------------------- */

    while (state.active >= Math.max(1, policy.maxConcurrency)) {
      await sleepImpl(50);
      if (signal?.aborted) {
        return { status: "transient", url: current.url.toString(), detail: "aborted" };
      }
    }
    const wait = state.nextFreeAt - Date.now();
    if (wait > 0) await sleepImpl(wait);
    state.nextFreeAt = Date.now() + policy.minRequestIntervalMs;
    state.active++;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), policy.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort);

    try {
      const headers: Record<string, string> = {
        "User-Agent": CRAWLER_USER_AGENT,
        Accept: accept ?? "text/html,application/json,application/xml;q=0.9,*/*;q=0.8",
      };

      const prior = conditional?.get(current.url.toString());
      if (prior?.etag) headers["If-None-Match"] = prior.etag;
      if (prior?.lastModified) headers["If-Modified-Since"] = prior.lastModified;

      onEvent?.({ kind: "attempt", url: redact(current.url), attempt });

      const response = await fetchImpl(current.url.toString(), {
        method: "GET",
        headers,
        // Taken one hop at a time so each destination is re-authorized.
        redirect: "manual",
        signal: controller.signal,
      });

      /* --------------------------- redirects --------------------------- */

      /*
       * 304 lives in the 3xx range but is not a redirect, and handling it
       * here would read "not modified" as a redirect with no Location and
       * report the page as permanently broken. It is settled below.
       */
      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        const location = response.headers.get("location");
        if (!location) {
          return {
            status: "permanent",
            httpStatus: response.status,
            url: current.url.toString(),
            detail: "Redirect with no Location header.",
          };
        }
        if (redirects >= maxRedirects) {
          return {
            status: "permanent",
            httpStatus: response.status,
            url: current.url.toString(),
            detail: `More than ${maxRedirects} redirects.`,
          };
        }

        /*
         * The hop that matters. Re-running the full gate here is what
         * stops an open redirect on an approved host from walking the
         * crawler onto an unapproved one, or onto 169.254.169.254.
         */
        try {
          current = regrant(current, location);
        } catch (error) {
          const detail =
            error instanceof AuthorizationError
              ? error.message
              : `Redirect to a URL that failed authorization.`;
          onEvent?.({ kind: "denied", url: redact(current.url), detail });
          return {
            status: "denied",
            reason: error instanceof AuthorizationError ? error.reason : "unsafe-url",
            url: current.url.toString(),
            detail,
          };
        }

        redirects++;
        onEvent?.({ kind: "redirect", url: redact(current.url) });
        attempt--; // A redirect is not a failed attempt.
        continue;
      }

      /* ---------------------------- 304 ---------------------------- */

      if (response.status === 304) {
        return {
          status: "not-modified",
          httpStatus: 304,
          url: current.url.toString(),
          durationMs: Date.now() - started,
        };
      }

      /* --------------------------- failures --------------------------- */

      if (response.status === 429 || response.status === 503) {
        const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
        state.failures++;
        if (attempt < maxRetries) {
          const delay = retryAfterMs ?? crawlBackoff(attempt);
          onEvent?.({ kind: "retry", url: redact(current.url), attempt, delayMs: delay, detail: String(response.status) });
          await sleepImpl(delay);
          continue;
        }
        return {
          status: "transient",
          httpStatus: response.status,
          url: current.url.toString(),
          detail: `HTTP ${response.status}`,
          retryAfterMs,
        };
      }

      if (response.status >= 500) {
        state.failures++;
        if (state.failures >= BREAKER_THRESHOLD) {
          state.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
        }
        if (attempt < maxRetries) {
          const delay = crawlBackoff(attempt);
          onEvent?.({ kind: "retry", url: redact(current.url), attempt, delayMs: delay, detail: String(response.status) });
          await sleepImpl(delay);
          continue;
        }
        return {
          status: "transient",
          httpStatus: response.status,
          url: current.url.toString(),
          detail: `HTTP ${response.status}`,
        };
      }

      if (response.status === 404 || response.status === 410) {
        state.failures = 0;
        return {
          status: "permanent",
          httpStatus: response.status,
          url: current.url.toString(),
          detail: `HTTP ${response.status}`,
        };
      }

      if (!response.ok) {
        /*
         * 401/403 are a refusal, not a gap. Reported as denied so a
         * caller cannot mistake them for "no listings here".
         */
        state.failures = 0;
        return {
          status: response.status === 401 || response.status === 403 ? "denied" : "permanent",
          reason: "not-authorized",
          httpStatus: response.status,
          url: current.url.toString(),
          detail: `HTTP ${response.status}`,
        } as FetchOutcome;
      }

      /* ----------------------------- body ----------------------------- */

      const { text, truncated } = await readBounded(response, maxBodyBytes);
      state.failures = 0;

      const etag = response.headers.get("etag") ?? undefined;
      const lastModified = response.headers.get("last-modified") ?? undefined;
      if (conditional && (etag || lastModified)) {
        conditional.set(current.url.toString(), { etag, lastModified });
      }

      return {
        status: "ok",
        httpStatus: response.status,
        body: text,
        url: current.url.toString(),
        headers: response.headers,
        durationMs: Date.now() - started,
        redirects,
        truncated,
      };
    } catch (error) {
      const aborted =
        signal?.aborted || (error instanceof Error && error.name === "AbortError");
      state.failures++;
      if (state.failures >= BREAKER_THRESHOLD) {
        state.openUntil = Date.now() + BREAKER_COOLDOWN_MS;
      }

      if (!aborted && attempt < maxRetries) {
        const delay = crawlBackoff(attempt);
        onEvent?.({
          kind: "retry",
          url: redact(current.url),
          attempt,
          delayMs: delay,
          detail: error instanceof Error ? error.name : "error",
        });
        await sleepImpl(delay);
        continue;
      }

      return {
        status: "transient",
        url: current.url.toString(),
        detail: aborted
          ? `Timed out after ${policy.timeoutMs}ms`
          : error instanceof Error
            ? error.message
            : String(error),
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      state.active = Math.max(0, state.active - 1);
    }
  }

  return {
    status: "transient",
    url: current.url.toString(),
    detail: "Retries exhausted.",
  };
}

/**
 * Read a body under a byte cap.
 *
 * Reports truncation rather than hiding it, because a truncated listing
 * page looks exactly like a short one — and a short one is what makes a
 * crawl look complete when it is not.
 */
async function readBounded(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { text: "", truncated: true };
  }

  if (!response.body) {
    const text = await response.text();
    return { text, truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total > maxBytes ? maxBytes : total);
  let offset = 0;
  for (const c of chunks) {
    if (offset + c.byteLength > merged.length) break;
    merged.set(c, offset);
    offset += c.byteLength;
  }

  return { text: new TextDecoder().decode(merged), truncated };
}

/** Convenience: authorize and fetch in one step. */
export async function fetchAs(
  sourceId: string,
  url: string,
  method: AccessMethod,
  options: CrawlFetchOptions = {},
): Promise<FetchOutcome> {
  let grant: FetchGrant;
  try {
    grant = authorize(sourceId, url, method);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      options.onEvent?.({ kind: "denied", url: redact(url), detail: error.message });
      return {
        status: "denied",
        reason: error.reason,
        url,
        detail: error.message,
      };
    }
    throw error;
  }
  return crawlFetch(grant, options);
}
