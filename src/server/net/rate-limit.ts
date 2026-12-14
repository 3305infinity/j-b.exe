import "server-only";

import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";

/**
 * Rate limiting for the app's own endpoints.
 *
 * Better Auth throttles `/api/auth/*` already — sign-in, sign-up, password
 * reset. Everything else was unthrottled, including the endpoints that
 * cost real money or real time: ATS discovery makes outbound requests on
 * demand, a manual sync starts a job, and extraction reprocessing spends
 * model credits per call. An authenticated user — or an administrator
 * whose session was stolen — could run any of them in a loop.
 *
 * ## Why Postgres and not Redis
 *
 * Redis is optional in this deployment. A limiter that silently does
 * nothing when `REDIS_URL` is unset is worse than none, because it reads
 * as protection. The counter lives in the same `RateLimit` table Better
 * Auth already uses, so it survives a restart and is shared across
 * processes without adding a dependency.
 *
 * ## The window
 *
 * A fixed window, not a sliding one. It allows a burst of up to `max` at
 * a window boundary, which for these limits is an acceptable looseness —
 * the point is to stop a loop, not to meter billing precisely. Fixed
 * windows cost one upsert; sliding windows cost a sorted set we would
 * need Redis for.
 */

export interface RateLimitRule {
  /** Seconds the window lasts. */
  windowSeconds: number;
  /** Requests permitted within one window. */
  max: number;
}

/**
 * What each endpoint allows.
 *
 * Keyed by a name the handler passes, not by path, so a route can rename
 * itself without silently losing its limit.
 */
export const RULES = {
  /** Outbound fetch per call. Interactive, so a person needs a few. */
  "admin:discover": { windowSeconds: 60, max: 10 },
  /** Starts a sync job against someone else's servers. */
  "admin:sync": { windowSeconds: 60, max: 5 },
  /** Spends model credits per listing. */
  "admin:reprocess": { windowSeconds: 300, max: 3 },
  /** Writes to the public catalogue. */
  "admin:write": { windowSeconds: 60, max: 60 },
  /** Ordinary user writes: saving, applying, alerts, profile edits. */
  "user:write": { windowSeconds: 60, max: 60 },
} as const satisfies Record<string, RateLimitRule>;

export type RuleName = keyof typeof RULES;

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Count one request against a rule.
 *
 * `subject` identifies who is being limited — a user id where there is a
 * session, otherwise the client address. Prefer the user id: addresses are
 * shared by everyone behind a campus NAT, and this product's users are
 * substantially students on exactly that.
 */
export async function rateLimit(
  rule: RuleName,
  subject: string,
): Promise<RateLimitResult> {
  const { windowSeconds, max } = RULES[rule];
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  const key = `jb:${rule}:${subject}`;

  const db = getPrisma();

  try {
    const existing = await db.rateLimit.findUnique({ where: { key } });

    const lastRequest = existing ? Number(existing.lastRequest) : 0;
    const windowStillOpen = existing !== null && now - lastRequest < windowMs;

    if (!windowStillOpen) {
      // New window. `upsert` rather than create: two requests can race here
      // and the loser must not throw a unique-constraint error at a user.
      await db.rateLimit.upsert({
        where: { key },
        create: { id: key, key, count: 1, lastRequest: BigInt(now) },
        update: { count: 1, lastRequest: BigInt(now) },
      });
      return { ok: true, remaining: max - 1, retryAfterSeconds: 0 };
    }

    if (existing.count >= max) {
      return {
        ok: false,
        remaining: 0,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((lastRequest + windowMs - now) / 1000),
        ),
      };
    }

    await db.rateLimit.update({
      where: { key },
      data: { count: { increment: 1 } },
    });

    return {
      ok: true,
      remaining: max - existing.count - 1,
      retryAfterSeconds: 0,
    };
  } catch (error) {
    /*
     * Fail open, loudly.
     *
     * The database being unreachable is already an outage; turning it into
     * "nobody can save a job either" makes it a worse one. The risk
     * accepted here is that a limiter outage is also a limiter bypass,
     * which is why it is logged rather than swallowed.
     */
    console.warn(
      `[rate-limit] ${rule} check failed, allowing request: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { ok: true, remaining: 0, retryAfterSeconds: 0 };
  }
}

/** The 429 body, with the header a well-behaved client will honour. */
export function tooManyRequests(result: RateLimitResult): NextResponse {
  return NextResponse.json(
    {
      error: "Too many requests. Wait a moment and try again.",
      code: "RATE_LIMITED",
      retryAfterSeconds: result.retryAfterSeconds,
    },
    {
      status: 429,
      headers: { "retry-after": String(result.retryAfterSeconds) },
    },
  );
}

/**
 * Guard shape matching `requireUser`/`requireAdmin`:
 *
 *     const limited = await enforceRateLimit("admin:sync", guard.user.id);
 *     if (limited) return limited;
 */
export async function enforceRateLimit(
  rule: RuleName,
  subject: string,
): Promise<NextResponse | null> {
  const result = await rateLimit(rule, subject);
  return result.ok ? null : tooManyRequests(result);
}
