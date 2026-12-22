/**
 * Worker entrypoint.
 *
 *   npm run worker
 *
 * Requires REDIS_URL. Without it the ingestion engine still works — use
 * `npm run ingest` to run a sync directly.
 *
 * ## Supervision
 *
 * This process is designed to be *restarted*, not to survive everything.
 * It exits non-zero on any fault it cannot reason about, and an external
 * supervisor — systemd, Docker's restart policy, the platform's own
 * process manager — brings it back. See docs/WORKERS.md.
 *
 * That is deliberate. An in-process "catch everything and carry on" loop
 * keeps a process alive in an unknown state, which is worse than a clean
 * restart: queues hold the work, and BullMQ hands any job that was in
 * flight to the next worker once its lock expires. Crashing loses nothing
 * and is the only way to be sure of the state afterwards.
 */
import "dotenv/config";

import {
  claimSingleInstance,
  releaseSingleInstance,
  watchForStopRequest,
} from "./lib/worker-lock";
import {
  startDiscoveryWorker,
  startExpiryWorker,
  startIngestionWorker,
} from "../src/server/workers/ingestion-worker";
import {
  startExtractionSweepWorker,
  startIntelligenceWorker,
} from "../src/server/workers/intelligence-worker";
import { describeOwnership } from "../src/server/scheduler-owner";
import { getPrisma, isDatabaseConfigured } from "../src/server/db";
import { startLinkCheckWorker } from "../src/server/workers/link-worker";
import { startNotificationWorkers } from "../src/server/workers/notification-worker";
import { createStore } from "../src/server/ingestion/store";
import {
  closeQueues,
  getQueueHealth,
  getRedis,
  isQueueEnabled,
  scheduleAllSources,
} from "../src/server/queue";

/** How long a graceful shutdown may take before it is forced. */
const SHUTDOWN_TIMEOUT_MS = Number(process.env.WORKER_SHUTDOWN_MS ?? 30_000);

/** How often to log queue depth. */
const HEARTBEAT_MS = Number(process.env.WORKER_HEARTBEAT_MS ?? 5 * 60_000);

/** How often to sweep for runs stuck in RUNNING. */
const REAP_INTERVAL_MS = Number(process.env.WORKER_REAP_MS ?? 30 * 60_000);

async function reapStaleRuns(): Promise<void> {
  try {
    const store = await createStore();
    if (!store.reapAbandonedRuns) return;
    const reaped = await store.reapAbandonedRuns(new Date().toISOString());
    if (reaped > 0) {
      console.warn(
        `[reaper] closed ${reaped} run(s) left RUNNING by a stopped process`,
      );
    }
  } catch (error) {
    // Never fatal: the reaper is housekeeping, and failing it must not
    // stop a worker that is otherwise processing jobs correctly.
    console.error(
      "[reaper] failed:",
      error instanceof Error ? error.message : error,
    );
  }
}

async function heartbeat(): Promise<void> {
  try {
    const health = await getQueueHealth();
    if (!health) return;
    const busy = health.filter(
      (q) => q.waiting + q.active + q.delayed + q.failed > 0,
    );
    if (busy.length === 0) {
      console.log("[heartbeat] all queues idle");
      return;
    }
    console.log(
      "[heartbeat] " +
        busy
          .map(
            (q) =>
              `${q.name}: ${q.waiting}w/${q.active}a/${q.delayed}d/${q.failed}f`,
          )
          .join("  "),
    );
  } catch (error) {
    console.error(
      "[heartbeat] failed:",
      error instanceof Error ? error.message : error,
    );
  }
}

async function main() {
  /*
   * Refuse to be the second worker.
   *
   * Two workers share the queue safely — BullMQ locks each job — but not
   * the database: each opens its own pool out of Supabase's budget of
   * fifteen clients, and a duplicate is the difference between fitting
   * and the EMAXCONNSESSION storm this guard was written after. Checked
   * before Redis so the message is about the real problem.
   */
  const claim = claimSingleInstance();
  if (!claim.ok) {
    const held = claim.heldBy!;
    console.error(
      `A worker is already running: pid ${held.pid}, up since ${held.startedAt}, ` +
        `DATABASE_POOL_MAX=${held.poolMax}.\n` +
        "Stop it with `npm run worker:stop` before starting another, or use that one.\n" +
        "If you are certain it is gone, delete .worker/worker.lock.",
    );
    process.exit(1);
  }

  if (!isQueueEnabled()) {
    console.error(
      "REDIS_URL is not set.\n" +
        "The ingestion engine does not require a queue — run `npm run ingest -- --all` instead.\n" +
        "Set REDIS_URL to run sources on a schedule.",
    );
    process.exit(1);
  }

  /**
   * Fail fast if Redis is not actually reachable.
   *
   * ioredis queues commands offline and retries forever, so without this
   * check the process starts, prints "running", and waits in silence
   * against an address that will never answer. Better to exit and let the
   * supervisor retry with a visible, counted restart.
   */
  const redis = getRedis();
  if (!redis) process.exit(1);
  try {
    await redis.ping();
  } catch (error) {
    console.error(
      "Redis is configured but unreachable:",
      error instanceof Error ? error.message : error,
    );
    process.exit(1);
  }

  // Anything left RUNNING by the process this one is replacing.
  await reapStaleRuns();

  console.log(describeOwnership());

  const { scheduled, skipped, released } = await scheduleAllSources();
  if (released.length > 0) {
    /*
     * These were live in Redis and would have kept firing. Logged
     * explicitly because "ingestion stopped happening here" is exactly
     * the kind of change that should never be silent.
     */
    console.log(
      `Released ${released.length} scheduler(s) now owned by GitHub Actions: ` +
        `${released.slice(0, 6).join(", ")}${released.length > 6 ? `, +${released.length - 6} more` : ""}`,
    );
  }
  console.log(`Scheduled: ${scheduled.join(", ") || "none"}`);
  console.log(`Skipped (not implemented or disabled): ${skipped.join(", ")}`);

  const workers = [
    startIngestionWorker(),
    startExpiryWorker(),
    startDiscoveryWorker(),
    // Without this, anything the app enqueues for extraction — every
    // newly ingested listing, every reprocess — sits in Redis forever and
    // the catalog silently never gains intelligence.
    startIntelligenceWorker(),
    // The producer for the queue above. Without it, extraction only ever
    // processes what ingestion happens to hand it, and a backlog that has
    // already accumulated is never looked at again.
    startExtractionSweepWorker(),
    // Application links go stale silently; nothing else notices.
    startLinkCheckWorker(),
    // Saved searches, matches, deadlines, follow-ups, and the delivery
    // sweep that actually sends them. Without these the Alert and
    // Notification rows are written and nothing ever leaves the machine.
    ...startNotificationWorkers(),
  ].filter((w) => w !== null);

  console.log(
    `\n${workers.length} worker(s) running. Ctrl+C, or \`npm run worker:stop\`, to stop.`,
  );

  const timers = [
    setInterval(() => void heartbeat(), HEARTBEAT_MS),
    setInterval(() => void reapStaleRuns(), REAP_INTERVAL_MS),
  ];

  /*
   * The only graceful stop available to a worker started in the
   * background on Windows. See `lib/worker-lock.ts` for why a signal
   * cannot do this here.
   */
  const unwatch = watchForStopRequest(() => {
    void shutdown("stop requested");
  });

  let shuttingDown = false;

  const shutdown = async (signal: string, code = 0) => {
    // A second Ctrl+C means "stop waiting", not "shut down twice".
    if (shuttingDown) {
      console.warn(`\n${signal} again — exiting immediately.`);
      process.exit(code || 1);
    }
    shuttingDown = true;
    console.log(`\n${signal} received, finishing active jobs...`);

    for (const timer of timers) clearInterval(timer);
    unwatch();
    releaseSingleInstance();

    /**
     * Bounded graceful shutdown.
     *
     * `worker.close()` waits for jobs that are still running. That is what
     * we want, but it is unbounded: a job blocked on a slow HTTP call
     * would hold the process open until the platform SIGKILLs it, which
     * is exactly the ungraceful stop this is meant to avoid. So the wait
     * is capped and then forced. Anything still in flight keeps its lock
     * and is reclaimed by the next worker when that lock expires.
     */
    const forced = new Promise<"timeout">((resolve) =>
      setTimeout(() => resolve("timeout"), SHUTDOWN_TIMEOUT_MS).unref(),
    );

    /**
     * Postgres is released last, after the jobs that were using it.
     *
     * Exiting without this left the pool's sockets to be torn down by
     * process exit. Supabase's pooler counts a client until its connection
     * actually ends, so an abrupt stop can hold slots out of a budget of
     * fifteen for as long as it takes a keepalive to notice — which is how
     * this repository's own test runs locked everyone out of the database
     * more than once. Closing the pool explicitly sends the FIN.
     *
     * Failure here must not block the exit: a worker that cannot reach the
     * database is exactly when shutdown matters most.
     */
    const closed = Promise.all(workers.map((w) => w!.close()))
      .then(() => closeQueues())
      .then(() =>
        isDatabaseConfigured()
          ? getPrisma()
              .$disconnect()
              .catch((error: unknown) => {
                console.warn(
                  "Could not close the database pool cleanly:",
                  error instanceof Error ? error.message : String(error),
                );
              })
          : undefined,
      )
      .then(() => "closed" as const);

    const outcome = await Promise.race([closed, forced]);
    if (outcome === "timeout") {
      console.warn(
        `Shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms — forcing exit. ` +
          "In-flight jobs will be reclaimed when their locks expire.",
      );
      process.exit(code || 1);
    }

    console.log("Shutdown complete.");
    process.exit(code);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  /**
   * Faults the workers' own error handlers did not catch.
   *
   * Exit non-zero so the supervisor restarts rather than leaving a live
   * process in an unknown state. A rejected promise here is a bug, and a
   * bug that keeps running silently is the expensive kind.
   */
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection:", reason);
    void shutdown("unhandledRejection", 1);
  });

  process.on("uncaughtException", (error) => {
    console.error("Uncaught exception:", error);
    void shutdown("uncaughtException", 1);
  });
}

main().catch((error) => {
  console.error("Worker failed to start:", error);
  process.exit(1);
});
