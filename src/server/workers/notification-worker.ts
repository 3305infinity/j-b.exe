import "server-only";

import { Worker, type Job } from "bullmq";

import {
  QUEUE_NAMES,
  QUEUE_PREFIX,
  WORKER_TUNING,
  getRedis,
  type JobPayloads,
} from "@/server/queue";
import { deliverPending } from "@/server/notifications/dispatch";
import { runAllAlerts } from "@/server/notifications/alerts";
import {
  runApplicationFollowUps,
  runDeadlineReminders,
  runDigest,
  runNewMatches,
} from "@/server/notifications/jobs";

/**
 * Workers for the notification queues.
 *
 * Concurrency is 1 on every one of them, and that is not conservatism. Each
 * producer walks every user and runs several queries per user; two copies
 * racing would double the database load for no gain, and — for the
 * producers — would rely entirely on the dedupe key to avoid double
 * notifications rather than treating that key as the last line of defence.
 *
 * Each handler returns a small summary, which BullMQ keeps on the completed
 * job. That is the operator's record of what a run actually did, and it is
 * why "did anyone get the digest?" is answerable without reading the logs.
 */

function connection() {
  return getRedis();
}

const OPTIONS = {
  concurrency: 1,
  prefix: QUEUE_PREFIX,
  ...WORKER_TUNING,
};

/**
 * Sends whatever is PENDING.
 *
 * The only queue here that touches the network, and the only one that
 * matters for retries: a producer's output is a database row, so a failed
 * producer simply runs again, while a failed *send* must not cause the
 * notification to be re-decided.
 */
export function startNotificationDeliveryWorker(): Worker | null {
  const redis = connection();
  if (!redis) return null;

  return new Worker(
    QUEUE_NAMES.notificationDelivery,
    async (job: Job<JobPayloads[typeof QUEUE_NAMES.notificationDelivery]>) => {
      const outcome = await deliverPending({ limit: job.data.limit ?? 100 });

      if (outcome.attempted > 0) {
        console.log(
          `[notify] delivered ${outcome.sent}/${outcome.attempted} ` +
            `(${outcome.failed} failed, ${outcome.skipped} skipped)`,
        );
      }

      return outcome;
    },
    { connection: redis, ...OPTIONS },
  );
}

/** Runs saved searches for one frequency band. */
export function startAlertScanWorker(): Worker | null {
  const redis = connection();
  if (!redis) return null;

  return new Worker(
    QUEUE_NAMES.alertScan,
    async (job: Job<JobPayloads[typeof QUEUE_NAMES.alertScan]>) => {
      const results = await runAllAlerts({
        frequencies: job.data.frequencies,
      });

      const notified = results.filter((r) => r.notified).length;
      const failed = results.filter((r) => r.skipped?.startsWith("failed"));

      console.log(
        `[alerts] scanned ${results.length}, notified ${notified}` +
          (failed.length > 0 ? `, ${failed.length} failed` : ""),
      );

      return { scanned: results.length, notified, failed: failed.length };
    },
    { connection: redis, ...OPTIONS },
  );
}

/** New matches, or the periodic roll-up when `digest` is set. */
export function startMatchScanWorker(): Worker | null {
  const redis = connection();
  if (!redis) return null;

  return new Worker(
    QUEUE_NAMES.matchScan,
    async (job: Job<JobPayloads[typeof QUEUE_NAMES.matchScan]>) => {
      const result = job.data.digest
        ? await runDigest({ frequency: job.data.digest })
        : await runNewMatches();

      const what = job.data.digest
        ? `${job.data.digest.toLowerCase()} digest`
        : "new matches";

      if (result.raised > 0 || result.duplicates > 0) {
        console.log(
          `[notify] ${what}: raised ${result.raised}, ` +
            `${result.duplicates} already sent`,
        );
      }

      return result;
    },
    { connection: redis, ...OPTIONS },
  );
}

export function startDeadlineReminderWorker(): Worker | null {
  const redis = connection();
  if (!redis) return null;

  return new Worker(
    QUEUE_NAMES.deadlineReminders,
    async () => {
      const result = await runDeadlineReminders();
      if (result.raised > 0) {
        console.log(`[notify] deadlines: raised ${result.raised}`);
      }
      return result;
    },
    { connection: redis, ...OPTIONS },
  );
}

/**
 * Application follow-ups.
 *
 * Runs on the `weekly-wrapped` queue, which was registered long ago and has
 * never had a producer or a handler. Reusing it rather than adding a ninth
 * queue keeps the Redis key space honest: an empty queue in the health
 * output is indistinguishable from a broken one.
 */
export function startFollowUpWorker(): Worker | null {
  const redis = connection();
  if (!redis) return null;

  return new Worker(
    QUEUE_NAMES.weeklyWrapped,
    async () => {
      const result = await runApplicationFollowUps();
      if (result.raised > 0) {
        console.log(`[notify] follow-ups: raised ${result.raised}`);
      }
      return result;
    },
    { connection: redis, ...OPTIONS },
  );
}

/** Every notification worker, for the entrypoint to start in one call. */
export function startNotificationWorkers(): Worker[] {
  return [
    startNotificationDeliveryWorker(),
    startAlertScanWorker(),
    startMatchScanWorker(),
    startDeadlineReminderWorker(),
    startFollowUpWorker(),
  ].filter((w): w is Worker => w !== null);
}
