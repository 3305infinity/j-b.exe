import { getLlmConfig } from "@/server/intelligence/llm/config";

/**
 * Free-tier budget enforcement and usage accounting.
 *
 * The point of this module is that running out of quota is a *normal,
 * handled* state, not an error: when the budget is spent the pipeline stops
 * calling the model and carries on with rules extraction. Jobs are never
 * dropped, queued work is never lost, and nothing escalates to a paid plan.
 *
 * Budgets are tracked per UTC day. The Prisma implementation survives a
 * restart; the in-memory one does not, which is why it warns.
 */

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface UsageRecord {
  provider: string;
  model: string;
  opportunityId?: string | null;
  usage: TokenUsage;
  latencyMs: number;
  /** "ok" | "rejected" | "error" | "rate-limited" | "timeout" */
  status: string;
  error?: string | null;
  /**
   * Set when `reserve()` already counted this request.
   *
   * Without it the request is counted twice — once at reservation and
   * once on completion — and the day's allowance is spent at double
   * rate. Token counts are always added here, because they are not known
   * until the response arrives.
   */
  reserved?: boolean;
}

export interface BudgetStatus {
  day: string;
  requestsUsed: number;
  requestsRemaining: number;
  tokensUsed: number;
  tokensRemaining: number;
  requestBudget: number;
  tokenBudget: number;
  exhausted: boolean;
  /** Set when the provider itself told us to back off. */
  rateLimitedUntil: string | null;
  errors: number;
}

export type BudgetDecision =
  | { allowed: true }
  | { allowed: false; reason: string; retryAfterMs?: number };

export interface BudgetTracker {
  /** Checked before every request. Never throws. */
  check(): Promise<BudgetDecision>;
  /**
   * Claim one request from the day's allowance, atomically.
   *
   * ## Why `check()` is not enough
   *
   * `check()` reads, the caller spends several seconds in an HTTP
   * request, and `record()` increments afterwards. Two workers that both
   * read "499 of 500 used" in that window both proceed, and the day ends
   * at 501. The increments in `record()` are atomic, but the *admission
   * decision* was never guarded — with N concurrent workers the budget
   * can be overshot by up to N-1 requests.
   *
   * A reservation closes that window by making the test and the
   * increment one statement. The caller that gets `allowed: true` has
   * already spent its request; the one that does not, stops.
   *
   * Optional on the interface so an implementation without a shared
   * store can decline to offer it, and callers fall back to `check()`.
   */
  reserve?(): Promise<BudgetDecision>;
  record(record: UsageRecord): Promise<void>;
  /** Called when the provider returns 429, so later calls stop early. */
  noteRateLimit(retryAfterMs: number): Promise<void>;
  status(): Promise<BudgetStatus>;
  /** Wait imposed by the minimum request interval. */
  throttleDelayMs(): number;
  reset(): Promise<void>;
}

export function utcDay(at: Date = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/*                                  In-memory                                 */
/* -------------------------------------------------------------------------- */

interface DayCounters {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  errors: number;
}

export class MemoryBudgetTracker implements BudgetTracker {
  private days = new Map<string, DayCounters>();
  private lastRequestAt = 0;
  private rateLimitedUntil = 0;
  private log: UsageRecord[] = [];

  private today(): DayCounters {
    const key = utcDay();
    let counters = this.days.get(key);
    if (!counters) {
      counters = { requests: 0, promptTokens: 0, completionTokens: 0, errors: 0 };
      this.days.set(key, counters);
    }
    return counters;
  }

  async check(): Promise<BudgetDecision> {
    const { limits } = getLlmConfig();
    const counters = this.today();

    if (this.rateLimitedUntil > Date.now()) {
      return {
        allowed: false,
        reason: "Provider rate limit in effect",
        retryAfterMs: this.rateLimitedUntil - Date.now(),
      };
    }

    if (counters.requests >= limits.dailyRequestBudget) {
      return {
        allowed: false,
        reason: `Daily request budget spent (${counters.requests}/${limits.dailyRequestBudget})`,
      };
    }

    const tokens = counters.promptTokens + counters.completionTokens;
    if (tokens >= limits.dailyTokenBudget) {
      return {
        allowed: false,
        reason: `Daily token budget spent (${tokens}/${limits.dailyTokenBudget})`,
      };
    }

    return { allowed: true };
  }

  /**
   * The same claim-then-call contract as the Postgres tracker.
   *
   * There is no race to close inside one process — JavaScript runs this
   * to completion before another task resumes — but the *contract* has
   * to match, or a caller written against `reserve()` would double-count
   * here and silently halve the allowance in development.
   */
  async reserve(): Promise<BudgetDecision> {
    const decision = await this.check();
    if (!decision.allowed) return decision;

    this.today().requests++;
    this.lastRequestAt = Date.now();
    return { allowed: true };
  }

  async record(record: UsageRecord): Promise<void> {
    const counters = this.today();
    if (!record.reserved) counters.requests++;
    counters.promptTokens += record.usage.promptTokens;
    counters.completionTokens += record.usage.completionTokens;
    if (record.status !== "ok") counters.errors++;

    this.lastRequestAt = Date.now();
    this.log.push(record);
    if (this.log.length > 500) this.log.shift();
  }

  async noteRateLimit(retryAfterMs: number): Promise<void> {
    this.rateLimitedUntil = Date.now() + Math.max(0, retryAfterMs);
  }

  async status(): Promise<BudgetStatus> {
    const { limits } = getLlmConfig();
    const counters = this.today();
    const tokens = counters.promptTokens + counters.completionTokens;

    return {
      day: utcDay(),
      requestsUsed: counters.requests,
      requestsRemaining: Math.max(0, limits.dailyRequestBudget - counters.requests),
      tokensUsed: tokens,
      tokensRemaining: Math.max(0, limits.dailyTokenBudget - tokens),
      requestBudget: limits.dailyRequestBudget,
      tokenBudget: limits.dailyTokenBudget,
      exhausted:
        counters.requests >= limits.dailyRequestBudget ||
        tokens >= limits.dailyTokenBudget,
      rateLimitedUntil:
        this.rateLimitedUntil > Date.now()
          ? new Date(this.rateLimitedUntil).toISOString()
          : null,
      errors: counters.errors,
    };
  }

  throttleDelayMs(): number {
    const { limits } = getLlmConfig();
    const since = Date.now() - this.lastRequestAt;
    return Math.max(0, limits.minRequestIntervalMs - since);
  }

  async reset(): Promise<void> {
    this.days.clear();
    this.lastRequestAt = 0;
    this.rateLimitedUntil = 0;
    this.log = [];
  }

  /** Test helper. */
  recentRequests(): UsageRecord[] {
    return [...this.log];
  }
}

/* -------------------------------------------------------------------------- */

let cached: BudgetTracker | null = null;

/**
 * Resolves the tracker.
 *
 * Uses Postgres when the rest of the system does, so a restart cannot reset
 * the day's spend and hand out a fresh quota.
 */
export async function getBudgetTracker(): Promise<BudgetTracker> {
  if (cached) return cached;

  if (process.env.INGESTION_STORE === "prisma" && process.env.DATABASE_URL) {
    const { PrismaBudgetTracker } = await import(
      "@/server/intelligence/llm/budget-prisma"
    );
    const tracker: BudgetTracker = new PrismaBudgetTracker();
    cached = tracker;
    return tracker;
  }

  const tracker: BudgetTracker = new MemoryBudgetTracker();
  cached = tracker;
  return tracker;
}

export function setBudgetTracker(tracker: BudgetTracker | null): void {
  cached = tracker;
}

/** Parses Groq's rate-limit headers. Returns null when absent. */
export function parseRetryAfterMs(headers: Headers): number | null {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return seconds * 1000;
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  }

  // Groq also sends x-ratelimit-reset-* as a duration like "7.66s" or "2m59s".
  for (const key of [
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
  ]) {
    const value = headers.get(key);
    if (!value) continue;
    const ms = parseDuration(value);
    if (ms !== null) return ms;
  }

  return null;
}

/** "7.66s", "2m59.56s", "1h2m" -> milliseconds. */
export function parseDuration(value: string): number | null {
  const match = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/.exec(
    value.trim(),
  );
  if (!match || match.slice(1).every((g) => g === undefined)) return null;

  const [, h, m, s, ms] = match;
  return Math.round(
    (Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0)) * 1000 +
      Number(ms ?? 0),
  );
}

/** Reads the remaining-quota headers Groq returns, for logging. */
export function parseRateLimitHeaders(headers: Headers) {
  return {
    limitRequests: headers.get("x-ratelimit-limit-requests"),
    remainingRequests: headers.get("x-ratelimit-remaining-requests"),
    limitTokens: headers.get("x-ratelimit-limit-tokens"),
    remainingTokens: headers.get("x-ratelimit-remaining-tokens"),
    resetRequests: headers.get("x-ratelimit-reset-requests"),
    resetTokens: headers.get("x-ratelimit-reset-tokens"),
  };
}
