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
import {
  DELEGABLE_TASKS,
  workerOwnsTask,
  type DelegableTask,
} from "@/server/scheduler-owner";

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
  /**
   * Find listings that still need extraction and queue them.
   *
   * Its own queue rather than a variant job on `intelligence`, for one
   * concrete reason: a worker only receives jobs from queues it has
   * subscribed to. When the sweep shared the intelligence queue, a worker
   * process still running the previous release picked a sweep job up,
   * tried to read `opportunityIds` from it, and failed with "ids is not
   * iterable" — observed, not hypothetical. Separate queues make a
   * rolling restart safe: an old worker cannot consume a queue it does
   * not know exists.
   */
  extractionSweep: "extraction-sweep",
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
  /**
   * Scan saved searches and raise notifications for new results.
   *
   * Carries the frequency band it is scanning, so the instant band can run
   * every few minutes without the daily and weekly bands being re-scanned
   * at the same cadence.
   */
  alertScan: "alert-scan",
  /** Find listings that newly match a profile, and the periodic roll-up. */
  matchScan: "match-scan",
  /**
   * Deliver whatever notifications are PENDING.
   *
   * Separate from every producer above, and that separation is the point:
   * a producer's job is done once the row is written, so a mail server
   * being down cannot cause the *decision* to be recomputed and retried.
   * This queue only ever re-attempts the send.
   */
  notificationDelivery: "notification-delivery",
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
  [QUEUE_NAMES.extractionSweep]: {
    batchSize?: number;
    maxBatches?: number;
  };
  [QUEUE_NAMES.expiry]: Record<string, never>;
  [QUEUE_NAMES.linkCheck]: {
    /** Specific listings, or omit to take the oldest unchecked batch. */
    opportunityIds?: string[];
    limit?: number;
  };
  [QUEUE_NAMES.deadlineReminders]: Record<string, never>;
  [QUEUE_NAMES.weeklyWrapped]: Record<string, never>;
  [QUEUE_NAMES.alertScan]: {
    frequencies?: ("INSTANT" | "DAILY" | "WEEKLY")[];
  };
  [QUEUE_NAMES.matchScan]: {
    /** Omit for the per-match scan; set for the roll-up. */
    digest?: "DAILY" | "WEEKLY";
  };
  [QUEUE_NAMES.notificationDelivery]: { limit?: number };
}

let connection: IORedis | null = null;

/**
 * Retry policy for every scheduled job.
 *
 * Scheduled jobs used to carry no `attempts` at all, so they inherited
 * BullMQ's default of one. A source whose API returned a single 503 was
 * simply skipped until its next interval — for a daily source, a one-second
 * blip cost a day of listings, and nothing in the logs said so.
 */
export const RETRY_POLICY = {
  attempts: Number(process.env.QUEUE_ATTEMPTS ?? 3),
  backoff: {
    type: "exponential" as const,
    delay: Number(process.env.QUEUE_BACKOFF_MS ?? 30_000),
  },
};

export function getRedis(): IORedis | null {
  if (!process.env.REDIS_URL) return null;
  if (connection) return connection;

  const client = new IORedis(process.env.REDIS_URL, {
    // Required by BullMQ: a blocking command must not be aborted by a
    // retry ceiling, or a worker waiting on a job looks like a failure.
    maxRetriesPerRequest: null,
    enableOfflineQueue: true,
  });

  /**
   * A connection error must be logged, not swallowed.
   *
   * ioredis reconnects on its own, and without a listener it does so in
   * silence — the worker looks alive and healthy while processing nothing.
   * An unhandled 'error' event on the client would also crash the process
   * on some paths, so this listener is load-bearing as well as diagnostic.
   */
  client.on("error", (error: Error) => {
    console.error(`[redis] ${error.message}`);
  });
  client.on("reconnecting", () => {
    console.warn("[redis] connection lost, reconnecting...");
  });
  client.on("ready", () => {
    console.log("[redis] connected");
  });

  connection = client;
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
/**
 * Scheduler keys each delegable task owns, so handing a task over can
 * remove exactly what it registered and nothing else.
 *
 * `ingestion` is a prefix because there is one scheduler per source;
 * the rest are single fixed keys.
 */
const TASK_SCHEDULERS: Record<
  DelegableTask,
  { queue: QueueName; prefix: string }
> = {
  ingestion: { queue: QUEUE_NAMES.ingestion, prefix: "ingest:" },
  expiry: { queue: QUEUE_NAMES.expiry, prefix: "expiry:" },
  linkCheck: { queue: QUEUE_NAMES.linkCheck, prefix: "link-check:" },
  extractionSweep: {
    queue: QUEUE_NAMES.extractionSweep,
    prefix: "extraction-sweep",
  },
};

/**
 * Remove the repeating schedulers for tasks this process no longer owns.
 *
 * ## Why skipping registration is not enough
 *
 * A BullMQ job scheduler lives in Redis, not in the process that created
 * it. Once `upsertJobScheduler` has run, the schedule keeps firing
 * whether or not anybody registers it again — and this worker still
 * *consumes* the ingestion queue, so the jobs would still be processed.
 *
 * So a worker that merely declined to re-register would carry on
 * ingesting on its old interval while the GitHub Actions cron ingested
 * the same boards: every sync twice, with nothing in either log saying
 * so. That is the precise failure `SCHEDULER_OWNER` exists to prevent,
 * and it was still possible until this ran. Twenty-seven `ingest:*`
 * schedulers were found persisted with live fire times.
 *
 * Only the keys a delegable task owns are removed. Notification, alert
 * and match schedulers are never touched: no workflow replaces them.
 */
export async function releaseDelegatedSchedulers(): Promise<string[]> {
  const removed: string[] = [];

  for (const task of DELEGABLE_TASKS) {
    if (workerOwnsTask(task)) continue;

    const { queue: queueName, prefix } = TASK_SCHEDULERS[task];
    const queue = getQueue(queueName);
    if (!queue) continue;

    // Paged: a source-per-scheduler queue can hold more than one page.
    for (;;) {
      const schedulers = await queue.getJobSchedulers(0, 200, true);
      const mine = schedulers.filter((s) => s.key?.startsWith(prefix));
      if (mine.length === 0) break;

      for (const s of mine) {
        await queue.removeJobScheduler(s.key);
        removed.push(s.key);
      }
      if (schedulers.length < 200) break;
    }
  }

  return removed;
}

export async function scheduleAllSources(): Promise<{
  scheduled: string[];
  skipped: string[];
  released: string[];
}> {
  const queue = getQueue(QUEUE_NAMES.ingestion);
  if (!queue) {
    return {
      scheduled: [],
      skipped: SOURCE_CATALOG.map((s) => s.id),
      released: [],
    };
  }

  /*
   * Drop anything a previous run registered for a task now owned
   * elsewhere, before registering what this process does own. Order
   * matters: releasing afterwards could remove a scheduler this call had
   * just written.
   */
  const released = await releaseDelegatedSchedulers();

  const scheduled: string[] = [];
  const skipped: string[] = [];

  /*
   * When GitHub Actions owns these, registering them here would run every
   * sync twice — once on this worker's interval and once on the cron.
   * See `scheduler-owner.ts`.
   */
  const ownsIngestion = workerOwnsTask("ingestion");

  for (const meta of SOURCE_CATALOG) {
    // Placeholders have nothing to run; scheduling them would just generate
    // a failed job every interval.
    if (meta.kind === "PLACEHOLDER" || !meta.enabledByDefault) {
      skipped.push(meta.id);
      continue;
    }

    if (!ownsIngestion) {
      skipped.push(meta.id);
      continue;
    }

    await queue.upsertJobScheduler(
      `ingest:${meta.id}`,
      { every: meta.defaultSyncIntervalMinutes * 60_000 },
      {
        name: QUEUE_NAMES.ingestion,
        data: { sourceId: meta.id },
        opts: { removeOnComplete: 50, removeOnFail: 200, ...RETRY_POLICY },
      },
    );
    scheduled.push(meta.id);
  }

  const expiryQueue = workerOwnsTask("expiry")
    ? getQueue(QUEUE_NAMES.expiry)
    : null;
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
  const linkQueue = workerOwnsTask("linkCheck")
    ? getQueue(QUEUE_NAMES.linkCheck)
    : null;
  if (linkQueue) {
    await linkQueue.upsertJobScheduler(
      "link-check:hourly",
      { every: 60 * 60_000 },
      {
        name: QUEUE_NAMES.linkCheck,
        data: { limit: 200 },
        opts: { removeOnComplete: 24, removeOnFail: 50, ...RETRY_POLICY },
      },
    );
  }

  /**
   * Extraction sweep.
   *
   * The queue had no scheduled producer for extraction. Ingestion queues
   * its own output now, but that only covers listings arriving from here
   * on; this is what drains the backlog that accumulated while nothing was
   * queueing at all, and what recovers batches lost to a crash.
   *
   * Every 10 minutes, with its own backpressure, so it is cheap to run
   * often and harmless when there is nothing to do.
   */
  const sweepQueue = workerOwnsTask("extractionSweep")
    ? getQueue(QUEUE_NAMES.extractionSweep)
    : null;
  if (sweepQueue) {
    await sweepQueue.upsertJobScheduler(
      "extraction-sweep",
      { every: Number(process.env.EXTRACTION_SWEEP_MS ?? 10 * 60_000) },
      {
        name: QUEUE_NAMES.extractionSweep,
        data: {},
        // Deliberately one attempt: the next sweep is minutes away and
        // reads live state, so retrying a stale scan buys nothing.
        opts: { removeOnComplete: 10, removeOnFail: 50, attempts: 1 },
      },
    );
  }

  await scheduleNotifications();

  return { scheduled, skipped, released };
}

/**
 * The notification cadences.
 *
 * Deliberately different intervals, because the cost of being late differs
 * per kind. A missed instant alert is a missed opportunity; a digest that
 * goes out an hour late is a digest.
 *
 * Delivery runs far more often than any producer: it is the retry path, and
 * a notification stuck PENDING because a mail server blinked should leave
 * within minutes, not wait for the next digest.
 */
export async function scheduleNotifications(): Promise<string[]> {
  if (!isQueueEnabled()) return [];

  const scheduled: string[] = [];

  const plan: {
    queue: QueueName;
    key: string;
    everyMs: number;
    data: Record<string, unknown>;
  }[] = [
    {
      queue: QUEUE_NAMES.notificationDelivery,
      key: "notifications:deliver",
      everyMs: Number(process.env.NOTIFY_DELIVER_MS ?? 2 * 60_000),
      data: { limit: 100 },
    },
    {
      queue: QUEUE_NAMES.alertScan,
      key: "alerts:instant",
      everyMs: Number(process.env.NOTIFY_INSTANT_MS ?? 15 * 60_000),
      data: { frequencies: ["INSTANT"] },
    },
    {
      queue: QUEUE_NAMES.alertScan,
      key: "alerts:daily",
      everyMs: 6 * 60 * 60_000,
      data: { frequencies: ["DAILY", "WEEKLY"] },
    },
    {
      queue: QUEUE_NAMES.matchScan,
      key: "matches:new",
      everyMs: Number(process.env.NOTIFY_MATCH_MS ?? 6 * 60 * 60_000),
      data: {},
    },
    /*
     * Both digest bands are scanned every three hours rather than once a
     * day. The producer's own dedupe key is the calendar period, so a
     * frequent scan cannot send twice — but a once-daily scan that happens
     * to fail means no digest at all that day.
     */
    {
      queue: QUEUE_NAMES.matchScan,
      key: "matches:digest-daily",
      everyMs: 3 * 60 * 60_000,
      data: { digest: "DAILY" },
    },
    {
      queue: QUEUE_NAMES.matchScan,
      key: "matches:digest-weekly",
      everyMs: 12 * 60 * 60_000,
      data: { digest: "WEEKLY" },
    },
    {
      queue: QUEUE_NAMES.deadlineReminders,
      key: "deadlines:daily",
      everyMs: Number(process.env.NOTIFY_DEADLINE_MS ?? 6 * 60 * 60_000),
      data: {},
    },
    {
      queue: QUEUE_NAMES.weeklyWrapped,
      key: "followups:daily",
      everyMs: 24 * 60 * 60_000,
      data: {},
    },
  ];

  for (const entry of plan) {
    const queue = getQueue(entry.queue);
    if (!queue) continue;

    await queue.upsertJobScheduler(
      entry.key,
      { every: entry.everyMs },
      {
        name: entry.queue,
        data: entry.data,
        opts: { removeOnComplete: 20, removeOnFail: 100, ...RETRY_POLICY },
      },
    );
    scheduled.push(entry.key);
  }

  return scheduled;
}

/* -------------------------------------------------------------------------- */
/*                            Worker defaults                                 */
/* -------------------------------------------------------------------------- */

/**
 * Stall detection, tuned for jobs that are legitimately slow.
 *
 * BullMQ considers a job stalled when its lock is not renewed within
 * `lockDuration` (default 30s). Renewal is a timer, so anything that
 * occupies the event loop for longer than that gets its job handed to
 * another worker *while the first is still running it* — the same sync
 * executing twice, which is how duplicate listings and doubled API usage
 * appear with nothing in the logs to explain them.
 *
 * A board sync and an extraction batch both routinely exceed 30 seconds,
 * so the lock is widened to five minutes. The cost is symmetrical: after a
 * hard crash, the dead worker's job is only reclaimed once the lock
 * expires. Five minutes of delay is a much better failure than silent
 * concurrent execution.
 *
 * `maxStalledCount` of 2 then allows a job to be reclaimed twice before
 * being failed outright, so one unlucky restart does not discard work.
 */
export const WORKER_TUNING = {
  lockDuration: Number(process.env.WORKER_LOCK_MS ?? 5 * 60_000),
  stalledInterval: Number(process.env.WORKER_STALLED_INTERVAL_MS ?? 30_000),
  maxStalledCount: Number(process.env.WORKER_MAX_STALLED ?? 2),
};

/* -------------------------------------------------------------------------- */
/*                              Queue health                                  */
/* -------------------------------------------------------------------------- */

export interface QueueHealth {
  name: QueueName;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
  paused: boolean;
  /** Schedulers registered on this queue, with their interval. */
  schedulers: { key: string; everyMs: number | null; next: string | null }[];
}

/**
 * Live counts per queue.
 *
 * Without this, "is the worker keeping up?" had no answer short of opening
 * Redis by hand. A backlog is invisible precisely when it matters most.
 */
export async function getQueueHealth(): Promise<QueueHealth[] | null> {
  if (!isQueueEnabled()) return null;

  const names = Object.values(QUEUE_NAMES) as QueueName[];
  const out: QueueHealth[] = [];

  for (const name of names) {
    const queue = getQueue(name);
    if (!queue) continue;

    const [counts, paused, schedulers] = await Promise.all([
      queue.getJobCounts("waiting", "active", "delayed", "failed", "completed"),
      queue.isPaused(),
      queue.getJobSchedulers(0, 50, true),
    ]);

    out.push({
      name,
      waiting: counts.waiting ?? 0,
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
      completed: counts.completed ?? 0,
      paused,
      schedulers: schedulers.map((s) => ({
        key: s.key,
        everyMs: s.every ? Number(s.every) : null,
        next: s.next ? new Date(Number(s.next)).toISOString() : null,
      })),
    });
  }

  return out;
}

export interface FailedJobSummary {
  queue: QueueName;
  id: string;
  name: string;
  reason: string;
  attemptsMade: number;
  failedAt: string | null;
}

/**
 * The most recent permanently-failed jobs, across every queue.
 *
 * A job that has exhausted its attempts is invisible otherwise: it leaves
 * the queue, nothing in the product changes, and the only trace is a log
 * line in a process nobody is watching.
 */
export async function getFailedJobs(limit = 20): Promise<FailedJobSummary[]> {
  if (!isQueueEnabled()) return [];

  const out: FailedJobSummary[] = [];

  for (const name of Object.values(QUEUE_NAMES) as QueueName[]) {
    const queue = getQueue(name);
    if (!queue) continue;

    const failed = await queue.getFailed(0, limit - 1);
    for (const job of failed) {
      out.push({
        queue: name,
        id: String(job.id),
        name: job.name,
        reason: job.failedReason ?? "unknown",
        attemptsMade: job.attemptsMade,
        failedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
      });
    }
  }

  return out
    .sort((a, b) => (b.failedAt ?? "").localeCompare(a.failedAt ?? ""))
    .slice(0, limit);
}

export async function closeQueues(): Promise<void> {
  for (const queue of queues.values()) await queue.close();
  queues.clear();
  await connection?.quit();
  connection = null;
}
