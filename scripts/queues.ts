/**
 * Queue inspection.
 *
 *   npm run queues                 depths, schedulers, recent failures
 *   npm run queues -- --failed     failed jobs with their reasons
 *   npm run queues -- --sweep      queue an extraction sweep now
 *   npm run queues -- --retry      retry every failed job
 *
 * Exists because a backlog is invisible otherwise. "Is extraction keeping
 * up?" previously required opening Redis by hand.
 */
import "dotenv/config";

import {
  closeQueues,
  getFailedJobs,
  getQueueHealth,
  isQueueEnabled,
  QUEUE_NAMES,
  getQueue,
} from "../src/server/queue";
import { sweepExtraction } from "../src/server/pipeline/extraction-sweep";

function minutes(ms: number | null): string {
  if (ms === null) return "—";
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.round(m / 60)}h` : `${m}m`;
}

async function main() {
  if (!isQueueEnabled()) {
    console.error("REDIS_URL is not set; there are no queues to inspect.");
    process.exit(1);
  }

  const args = process.argv.slice(2);

  if (args.includes("--sweep")) {
    const result = await sweepExtraction();
    console.log(
      result.skippedReason
        ? `Sweep skipped: ${result.skippedReason}`
        : `Sweep queued ${result.queued} listing(s) in ${result.batches} batch(es); ${result.pending} pending.`,
    );
    await closeQueues();
    return;
  }

  if (args.includes("--retry")) {
    let retried = 0;
    for (const name of Object.values(QUEUE_NAMES)) {
      const queue = getQueue(name);
      if (!queue) continue;
      const failed = await queue.getFailed(0, 999);
      for (const job of failed) {
        await job.retry();
        retried++;
      }
    }
    console.log(`Retried ${retried} failed job(s).`);
    await closeQueues();
    return;
  }

  const health = await getQueueHealth();
  if (!health) {
    console.error("No queue health available.");
    process.exit(1);
  }

  console.log("\nQueue depths\n");
  console.log(
    "  " +
      "queue".padEnd(20) +
      "waiting".padStart(9) +
      "active".padStart(8) +
      "delayed".padStart(9) +
      "failed".padStart(8) +
      "done".padStart(8),
  );
  for (const q of health) {
    console.log(
      "  " +
        (q.paused ? `${q.name} (paused)` : q.name).padEnd(20) +
        String(q.waiting).padStart(9) +
        String(q.active).padStart(8) +
        String(q.delayed).padStart(9) +
        String(q.failed).padStart(8) +
        String(q.completed).padStart(8),
    );
  }

  console.log("\nSchedulers\n");
  const schedulers = health.flatMap((q) =>
    q.schedulers.map((s) => ({ queue: q.name, ...s })),
  );
  if (schedulers.length === 0) {
    console.log("  none registered — run `npm run worker` to register them.");
  }
  for (const s of schedulers) {
    console.log(
      `  ${s.key.padEnd(34)} every ${minutes(s.everyMs).padEnd(5)} next ${s.next ?? "—"}`,
    );
  }

  const failures = await getFailedJobs(args.includes("--failed") ? 50 : 10);
  console.log(`\nRecent failures (${failures.length})\n`);
  if (failures.length === 0) console.log("  none");
  for (const f of failures) {
    console.log(
      `  [${f.queue}] ${f.id} after ${f.attemptsMade} attempt(s) — ${f.reason.slice(0, 140)}`,
    );
  }

  console.log("");
  await closeQueues();
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
