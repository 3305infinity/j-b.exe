/**
 * Worker reliability verification, against real Redis.
 *
 *   npm run verify:workers
 *
 * Every check here drives an actual failure and watches what recovers.
 * Reading the configuration back would prove nothing: `attempts: 3` in a
 * file does not demonstrate that a job which throws twice still completes,
 * and a `lockDuration` constant does not demonstrate that a job abandoned
 * by a killed worker is ever picked up again.
 *
 * The scenarios run on their own queue under a throwaway prefix, so this
 * never touches production queues. The last section only *reads* the real
 * queues, and says so.
 */
import "dotenv/config";

import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";

import {
  RETRY_POLICY,
  WORKER_TUNING,
  closeQueues,
  getQueueHealth,
  isQueueEnabled,
} from "../src/server/queue";

let failures = 0;

function check(name: string, ok: boolean, detail = "") {
  if (ok) console.log(`  PASS  ${name}`);
  else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for a condition, polling, up to `timeout`. */
async function until(
  predicate: () => Promise<boolean>,
  timeout = 20_000,
  step = 250,
): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(step);
  }
  return false;
}

const PREFIX = `jbverify-${process.pid}`;

async function main() {
  if (!isQueueEnabled()) {
    console.error("REDIS_URL is not set; worker recovery cannot be verified.");
    process.exit(1);
  }

  const connection = new IORedis(process.env.REDIS_URL!, {
    maxRetriesPerRequest: null,
  });
  connection.on("error", (e) => console.error("[redis]", e.message));

  const queueName = "recovery";
  const queue = new Queue(queueName, { connection, prefix: PREFIX });

  /* ---------------------------------------------------------------- */
  console.log("\nTransient failure recovery");
  /* ---------------------------------------------------------------- */
  {
    /**
     * A job that fails twice and succeeds on the third attempt.
     *
     * This is the shape of every real transient fault: a source API
     * returning 503, a dropped connection. Before retries were attached
     * to scheduled jobs, the first failure was the last — the job was
     * dropped and the source silently skipped its interval.
     */
    let attempts = 0;
    const worker = new Worker(
      queueName,
      async () => {
        attempts++;
        if (attempts < 3) throw new Error(`simulated transient fault #${attempts}`);
        return { attempts };
      },
      { connection, prefix: PREFIX, concurrency: 1 },
    );

    const job = await queue.add(
      "retry-then-succeed",
      {},
      // Same policy the scheduled jobs carry, with the backoff shortened
      // so the test does not sit through two real 30s waits.
      { ...RETRY_POLICY, backoff: { type: "exponential", delay: 200 } },
    );

    const done = await until(async () => {
      const state = await job.getState();
      return state === "completed" || state === "failed";
    });

    const state = await job.getState();
    check(
      "a job failing twice still completes on its third attempt",
      done && state === "completed" && attempts === 3,
      `state=${state} attempts=${attempts}`,
    );
    check(
      `retry policy allows ${RETRY_POLICY.attempts} attempts`,
      RETRY_POLICY.attempts >= 3,
      String(RETRY_POLICY.attempts),
    );

    await worker.close();
  }

  /* ---------------------------------------------------------------- */
  console.log("\nPermanent failure is visible");
  /* ---------------------------------------------------------------- */
  {
    const worker = new Worker(
      queueName,
      async () => {
        throw new Error("simulated permanent fault");
      },
      { connection, prefix: PREFIX, concurrency: 1 },
    );

    const job = await queue.add(
      "always-fails",
      {},
      { attempts: 2, backoff: { type: "fixed", delay: 100 } },
    );

    const settled = await until(async () => (await job.getState()) === "failed");
    const failedList = await queue.getFailed(0, 20);

    check(
      "a job that exhausts its attempts lands in the failed set",
      settled && failedList.some((j) => j.id === job.id),
      `state=${await job.getState()}`,
    );
    check(
      "the failure reason is retained for an operator to read",
      failedList.find((j) => j.id === job.id)?.failedReason ===
        "simulated permanent fault",
    );

    await worker.close();
  }

  /* ---------------------------------------------------------------- */
  console.log("\nCrash recovery: a job abandoned mid-flight");
  /* ---------------------------------------------------------------- */
  {
    /**
     * The scenario that matters most, and the one configuration alone
     * cannot establish.
     *
     * Worker A picks the job up and is then killed while holding it —
     * `close(true)` is a force close, which abandons the active job
     * without returning it to the queue, exactly as `kill -9` would.
     * The job is left in `active` with a lock nobody will renew.
     *
     * Worker B must notice the expired lock and reprocess the job. If
     * stall detection did not work, that job would sit in `active`
     * forever and the work would simply be lost — which is the failure
     * mode this whole exercise is about.
     */
    const stallQueue = new Queue("stall", { connection, prefix: PREFIX });
    await stallQueue.add("abandoned", { marker: "recover-me" });

    let aStarted = false;
    const workerA = new Worker(
      "stall",
      async () => {
        aStarted = true;
        // Hold the job open; this worker is about to be killed.
        await sleep(60_000);
        return { by: "A" };
      },
      {
        connection,
        prefix: PREFIX,
        concurrency: 1,
        lockDuration: 1_000,
        stalledInterval: 1_000,
      },
    );

    await until(async () => aStarted, 10_000);
    check("worker A picked the job up", aStarted);

    // Kill it mid-job, without letting it finish or release the lock.
    await workerA.close(true);

    let recoveredBy = "";
    const workerB = new Worker(
      "stall",
      async (job) => {
        recoveredBy = String(job.data?.marker ?? "");
        return { by: "B" };
      },
      {
        connection,
        prefix: PREFIX,
        concurrency: 1,
        lockDuration: 1_000,
        stalledInterval: 1_000,
        maxStalledCount: 2,
      },
    );

    const recovered = await until(async () => recoveredBy !== "", 30_000);

    check(
      "a job abandoned by a killed worker is reclaimed and reprocessed",
      recovered && recoveredBy === "recover-me",
      recovered ? `marker=${recoveredBy}` : "never reclaimed within 30s",
    );

    await workerB.close();
    await stallQueue.obliterate({ force: true }).catch(() => {});
    await stallQueue.close();
  }

  /* ---------------------------------------------------------------- */
  console.log("\nDuplicate processing is prevented");
  /* ---------------------------------------------------------------- */
  {
    const dupQueue = new Queue("dedup", { connection, prefix: PREFIX });
    // The real shape the sweep produces. Hyphens, not colons — BullMQ
    // rejects a colon in a custom job id, which this check first caught.
    const id = "sweep-1-abc-50";

    await dupQueue.add("batch", { n: 1 }, { jobId: id });
    await dupQueue.add("batch", { n: 2 }, { jobId: id });

    const waiting = await dupQueue.getWaitingCount();

    check(
      "re-adding a batch under the same job id does not queue it twice",
      waiting === 1,
      `waiting=${waiting}`,
    );

    // This is exactly what the extraction sweep relies on: it selects by
    // catalog state, so overlapping passes naturally re-select the same
    // listings, and the deterministic id turns that into a no-op.
    const stored = await dupQueue.getJob(id);
    check(
      "the first batch is the one kept",
      stored?.data?.n === 1,
      `n=${stored?.data?.n}`,
    );

    await dupQueue.obliterate({ force: true }).catch(() => {});
    await dupQueue.close();
  }

  /* ---------------------------------------------------------------- */
  console.log("\nGraceful shutdown finishes in-flight work");
  /* ---------------------------------------------------------------- */
  {
    const gQueue = new Queue("graceful", { connection, prefix: PREFIX });

    let finished = false;
    const worker = new Worker(
      "graceful",
      async () => {
        await sleep(1_500);
        finished = true;
        return { ok: true };
      },
      { connection, prefix: PREFIX, concurrency: 1 },
    );

    await gQueue.add("slow", {});
    await until(async () => (await gQueue.getActiveCount()) === 1, 10_000);

    // A non-forced close is the SIGTERM path: it must wait.
    await worker.close();

    check(
      "a non-forced close waits for the active job rather than dropping it",
      finished,
    );

    await gQueue.obliterate({ force: true }).catch(() => {});
    await gQueue.close();
  }

  /* ---------------------------------------------------------------- */
  console.log("\nConfiguration that the scenarios above depend on");
  /* ---------------------------------------------------------------- */
  {
    check(
      "the job lock outlasts a slow sync (>= 2 minutes)",
      WORKER_TUNING.lockDuration >= 120_000,
      `${WORKER_TUNING.lockDuration}ms`,
    );
    check(
      "a job may be reclaimed more than once before being failed",
      WORKER_TUNING.maxStalledCount >= 2,
      String(WORKER_TUNING.maxStalledCount),
    );
  }

  /* ---------------------------------------------------------------- */
  console.log("\nProduction queues (read-only)");
  /* ---------------------------------------------------------------- */
  {
    const health = await getQueueHealth();
    if (!health) {
      console.log("  no queues reachable");
    } else {
      const sweep = health
        .flatMap((q) => q.schedulers)
        .find((s) => s.key === "extraction-sweep");

      check(
        "an extraction sweep is scheduled",
        Boolean(sweep),
        sweep
          ? ""
          : "not registered — run `npm run worker` once to register schedulers",
      );

      for (const q of health) {
        console.log(
          `  ${q.name.padEnd(20)} ${q.waiting}w ${q.active}a ${q.delayed}d ` +
            `${q.failed}f ${q.completed}done`,
        );
      }
    }
  }

  /* ---------------------------------------------------------------- */

  await queue.obliterate({ force: true }).catch(() => {});
  await queue.close();
  await closeQueues();
  await connection.quit();

  console.log(
    failures === 0
      ? "\nAll worker recovery checks passed.\n"
      : `\n${failures} worker ${failures === 1 ? "check" : "checks"} failed.\n`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
