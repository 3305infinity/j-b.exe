/**
 * Background job wiring — BullMQ over Redis.
 *
 * The ingestion engine runs perfectly well without this: `npm run ingest`
 * drives it synchronously. The queue is what turns it into a service — one
 * repeatable job per source on its own cadence, plus discovery and expiry.
 *
 * Everything degrades safely when REDIS_URL is unset: `getQueue` returns null
 * and `enqueue` returns false rather than throwing, so a caller can check and
 * fall back to running inline.
 *
 * Server-only. Never import from a client component.
 */
import "server-only";

import { Queue, type JobsOptions } from "bullmq";
import IORedis from "ioredis";

import { SOURCE_CATALOG } from "@/lib/sources/catalog";

/**
 * Redis key namespace for every queue.
 *
 * BullMQ rejects a colon in a queue *name* (it is the Redis key separator),
 * so namespacing goes here instead of being baked into the names. This was
 * only discovered once the queues were constructed against real Redis.
 */
export const QUEUE_PREFIX = process.env.QUEUE_PREFIX ?? "jbfinder";

export const QUEUE_NAMES = {
  /** Pull listings for one source from its registered boards. */
  ingestion: "ingestion",
  /** Find company career pages and detect their ATS. */
  discovery: "discovery",
  /** Extract structured intelligence from ingested listings. */
  intelligence: "intelligence",
  /** Move past-deadline listings to EXPIRED. */
  expiry: "expiry",
  /**
   * Check that application links still reach their posting.
   *
   * A queue rather than a request-time check: verifying on render would
   * fire an outbound request per card per page view, hammering employers'
   * sites and making Discover as slow as the slowest ATS.
   */
  linkCheck: "link-check",
  /** "Closes in 3 days" nudges for saved opportunities. */
  deadlineReminders: "deadline-reminders",
  /** Sunday Wrapped digests. */
  weeklyWrapped: "weekly-wrapped",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface JobPayloads {
  [QUEUE_NAMES.ingestion]: {
    sourceId: string;
    boardIdentifiers?: string[];
    limitPerBoard?: number;
  };
  [QUEUE_NAMES.discovery]: {
    via: "serpapi" | "reddit";
    queries?: string[];
    subreddits?: string[];
  };
  [QUEUE_NAMES.intelligence]: {
    opportunityIds: string[];
    force?: boolean;
    rulesOnly?: boolean;
  };
  [QUEUE_NAMES.expiry]: Record<string, never>;
  [QUEUE_NAMES.linkCheck]: {
    /** Specific listings, or omit to take the oldest unchecked batch. */
    opportunityIds?: string[];
    limit?: number;
  };
  [QUEUE_NAMES.deadlineReminders]: { userId: string; opportunityId: string };
  [QUEUE_NAMES.weeklyWrapped]: { userId: string };
}

let connection: IORedis | null = null;

export function getRedis(): IORedis | null {
  if (!process.env.REDIS_URL) return null;
  connection ??= new IORedis(process.env.REDIS_URL, {
    maxRetriesPerRequest: null,
  });
  return connection;
}

const queues = new Map<string, Queue>();

/** Returns null when Redis is not configured. */
export function getQueue(name: QueueName): Queue | null {
  const redis = getRedis();
  if (!redis) return null;

  if (!queues.has(name)) {
    queues.set(
      name,
      new Queue(name, { connection: redis, prefix: QUEUE_PREFIX }),
    );
  }
  return queues.get(name) ?? null;
}

/**
 * Enqueue a job if the queue is available. Returns false when Redis is not
 * configured, so callers degrade instead of throwing.
 */
export async function enqueue<N extends QueueName>(
  name: N,
  payload: JobPayloads[N],
  options?: JobsOptions,
): Promise<boolean> {
  const queue = getQueue(name);
  if (!queue) return false;

  await queue.add(name, payload, {
    removeOnComplete: 100,
    removeOnFail: 500,
    attempts: 3,
    backoff: { type: "exponential", delay: 5_000 },
    ...options,
  });
  return true;
}

export function isQueueEnabled(): boolean {
  return Boolean(process.env.REDIS_URL);
}

/**
 * Registers one repeating ingestion job per implemented source, each on its
 * own cadence, plus a daily expiry sweep.
 *
 * Uses BullMQ's job scheduler (v5+) rather than the removed `repeat` option.
 * Scheduler keys are deterministic, so re-running this updates the cadence
 * instead of stacking duplicate schedules.
 */
export async function scheduleAllSources(): Promise<{
  scheduled: string[];
  skipped: string[];
}> {
  const queue = getQueue(QUEUE_NAMES.ingestion);
  if (!queue) {
    return {
      scheduled: [],
      skipped: SOURCE_CATALOG.map((s) => s.id),
    };
  }

  const scheduled: string[] = [];
  const skipped: string[] = [];

  for (const meta of SOURCE_CATALOG) {
    // Placeholders have nothing to run; scheduling them would just generate
    // a failed job every interval.
    if (meta.kind === "PLACEHOLDER" || !meta.enabledByDefault) {
      skipped.push(meta.id);
      continue;
    }

    await queue.upsertJobScheduler(
      `ingest:${meta.id}`,
      { every: meta.defaultSyncIntervalMinutes * 60_000 },
      {
        name: QUEUE_NAMES.ingestion,
        data: { sourceId: meta.id },
        opts: { removeOnComplete: 50, removeOnFail: 200 },
      },
    );
    scheduled.push(meta.id);
  }

  const expiryQueue = getQueue(QUEUE_NAMES.expiry);
  if (expiryQueue) {
    await expiryQueue.upsertJobScheduler(
      "expiry:daily",
      { every: 24 * 60 * 60_000 },
      {
        name: QUEUE_NAMES.expiry,
        data: {},
        opts: { removeOnComplete: 10 },
      },
    );
  }

  /**
   * Link verification, hourly.
   *
   * Each run takes a bounded batch of the longest-unchecked listings, so
   * the backlog drains steadily without any one run being long enough to
   * be worth interrupting. Hourly rather than daily because a dead apply
   * link is the most damaging thing this product can show, and the check
   * costs one HEAD request per listing.
   */
  const linkQueue = getQueue(QUEUE_NAMES.linkCheck);
  if (linkQueue) {
    await linkQueue.upsertJobScheduler(
      "link-check:hourly",
      { every: 60 * 60_000 },
      {
        name: QUEUE_NAMES.linkCheck,
        data: { limit: 200 },
        opts: { removeOnComplete: 24, removeOnFail: 50 },
      },
    );
  }

  return { scheduled, skipped };
}

export async function closeQueues(): Promise<void> {
  for (const queue of queues.values()) await queue.close();
  queues.clear();
  await connection?.quit();
  connection = null;
}
