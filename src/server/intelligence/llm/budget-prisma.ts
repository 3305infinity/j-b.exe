import "server-only";

import type { PrismaClient } from "@prisma/client";

import { getPrisma } from "@/server/db";
import {
  utcDay,
  type BudgetDecision,
  type BudgetStatus,
  type BudgetTracker,
  type UsageRecord,
} from "@/server/intelligence/llm/budget";
import { getLlmConfig } from "@/server/intelligence/llm/config";

/**
 * Postgres-backed budget tracker.
 *
 * The reason this exists rather than just counting in memory: a process
 * restart would otherwise reset the day's spend and hand out a fresh free
 * quota, which is exactly the failure a zero-budget project cannot afford.
 *
 * Counters are incremented atomically, so two workers racing cannot both
 * read "499 of 500 used" and each decide they have room.
 */
export class PrismaBudgetTracker implements BudgetTracker {
  private db: PrismaClient;
  private lastRequestAt = 0;

  constructor(client?: PrismaClient) {
    this.db = client ?? getPrisma();
  }

  private provider(): string {
    return getLlmConfig().provider;
  }

  private async today() {
    const day = utcDay();
    const provider = this.provider();
    const config = getLlmConfig();

    return this.db.llmUsageDay.upsert({
      where: { day_provider: { day, provider } },
      create: { day, provider, model: config.groq.model },
      update: {},
    });
  }

  async check(): Promise<BudgetDecision> {
    const { limits } = getLlmConfig();
    const row = await this.today();

    if (row.rateLimitedUntil && row.rateLimitedUntil.getTime() > Date.now()) {
      return {
        allowed: false,
        reason: "Provider rate limit in effect",
        retryAfterMs: row.rateLimitedUntil.getTime() - Date.now(),
      };
    }

    if (row.requests >= limits.dailyRequestBudget) {
      return {
        allowed: false,
        reason: `Daily request budget spent (${row.requests}/${limits.dailyRequestBudget})`,
      };
    }

    const tokens = row.promptTokens + row.completionTokens;
    if (tokens >= limits.dailyTokenBudget) {
      return {
        allowed: false,
        reason: `Daily token budget spent (${tokens}/${limits.dailyTokenBudget})`,
      };
    }

    return { allowed: true };
  }

  /**
   * Claim one request from today's allowance in a single statement.
   *
   * The `WHERE` clause carries both limits and the rate-limit window, so
   * the test and the increment cannot be separated by another worker's
   * request. Zero rows updated means the budget was already spent — by
   * this process or any other — and the caller must not call the model.
   *
   * `check()` remains for callers that only want to ask. It is still
   * racy by nature, and that is fine for reporting; it is not fine for
   * admission, which is why this exists.
   */
  async reserve(): Promise<BudgetDecision> {
    const { limits } = getLlmConfig();
    // Ensures the row exists, so the conditional UPDATE below has
    // something to match on the first request of a new UTC day.
    await this.today();

    const day = utcDay();
    const provider = this.provider();

    const updated = await this.db.$executeRaw`
      UPDATE "LlmUsageDay"
         SET "requests" = "requests" + 1,
             "lastRequestAt" = now()
       WHERE "day" = ${day}
         AND "provider" = ${provider}
         AND "requests" < ${limits.dailyRequestBudget}
         AND ("promptTokens" + "completionTokens") < ${limits.dailyTokenBudget}
         AND ("rateLimitedUntil" IS NULL OR "rateLimitedUntil" <= now())
    `;

    if (updated > 0) {
      this.lastRequestAt = Date.now();
      return { allowed: true };
    }

    // Denied. Read the row once more to say *which* limit stopped it,
    // because "budget exhausted" and "rate limited for another 40
    // seconds" call for different responses from the caller.
    return this.check();
  }

  async record(record: UsageRecord): Promise<void> {
    const day = utcDay();
    const provider = record.provider;

    /*
     * `requests` is incremented here only when the call was not already
     * reserved. Counting it in both places would spend the day's
     * allowance at twice the rate it is actually used.
     */
    const requestDelta = record.reserved ? 0 : 1;

    // Atomic increments — two workers cannot both think they had room.
    await this.db.llmUsageDay.upsert({
      where: { day_provider: { day, provider } },
      create: {
        day,
        provider,
        model: record.model,
        requests: requestDelta,
        promptTokens: record.usage.promptTokens,
        completionTokens: record.usage.completionTokens,
        errors: record.status === "ok" ? 0 : 1,
        rateLimited: record.status === "rate-limited" ? 1 : 0,
        lastRequestAt: new Date(),
      },
      update: {
        model: record.model,
        requests: { increment: requestDelta },
        promptTokens: { increment: record.usage.promptTokens },
        completionTokens: { increment: record.usage.completionTokens },
        errors: { increment: record.status === "ok" ? 0 : 1 },
        rateLimited: { increment: record.status === "rate-limited" ? 1 : 0 },
        lastRequestAt: new Date(),
      },
    });

    await this.db.llmRequestLog.create({
      data: {
        provider: record.provider,
        model: record.model,
        opportunityId: record.opportunityId ?? null,
        promptTokens: record.usage.promptTokens,
        completionTokens: record.usage.completionTokens,
        totalTokens: record.usage.totalTokens,
        latencyMs: Math.round(record.latencyMs),
        status: record.status,
        error: record.error ?? null,
      },
    });

    this.lastRequestAt = Date.now();
  }

  async noteRateLimit(retryAfterMs: number): Promise<void> {
    const day = utcDay();
    const provider = this.provider();
    const until = new Date(Date.now() + Math.max(0, retryAfterMs));

    await this.db.llmUsageDay.upsert({
      where: { day_provider: { day, provider } },
      create: {
        day,
        provider,
        model: getLlmConfig().groq.model,
        rateLimitedUntil: until,
      },
      update: { rateLimitedUntil: until },
    });
  }

  async status(): Promise<BudgetStatus> {
    const { limits } = getLlmConfig();
    const row = await this.today();
    const tokens = row.promptTokens + row.completionTokens;

    return {
      day: row.day,
      requestsUsed: row.requests,
      requestsRemaining: Math.max(0, limits.dailyRequestBudget - row.requests),
      tokensUsed: tokens,
      tokensRemaining: Math.max(0, limits.dailyTokenBudget - tokens),
      requestBudget: limits.dailyRequestBudget,
      tokenBudget: limits.dailyTokenBudget,
      exhausted:
        row.requests >= limits.dailyRequestBudget ||
        tokens >= limits.dailyTokenBudget,
      rateLimitedUntil:
        row.rateLimitedUntil && row.rateLimitedUntil.getTime() > Date.now()
          ? row.rateLimitedUntil.toISOString()
          : null,
      errors: row.errors,
    };
  }

  throttleDelayMs(): number {
    const { limits } = getLlmConfig();
    const since = Date.now() - this.lastRequestAt;
    return Math.max(0, limits.minRequestIntervalMs - since);
  }

  async reset(): Promise<void> {
    await this.db.llmUsageDay.deleteMany({ where: { day: utcDay() } });
  }

  /** Recent calls, newest first. Surfaced in the admin dashboard. */
  async recentRequests(limit = 25) {
    return this.db.llmRequestLog.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}
