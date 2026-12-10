import "server-only";

import { Worker, type Job } from "bullmq";

import { EXTRACTION_VERSION } from "@/server/intelligence/extract";
import { sweepExtraction } from "@/server/pipeline/extraction-sweep";
import { extractByIds } from "@/server/pipeline/orchestrator";
import {
  QUEUE_NAMES,
  QUEUE_PREFIX,
  WORKER_TUNING,
  getRedis,
  type JobPayloads,
} from "@/server/queue";

/**
 * Extraction worker.
 *
 * Reads its inputs from the unified catalog, so it sees exactly the rows
 * ingestion persisted — the previous version read from a separate in-memory
 * repository that nothing populated, which is why extraction never ran
 * automatically.
 *
 * Runs separately from ingestion on purpose: extraction is slower and may
 * call a language model, and a slow or unavailable model must never hold up
 * the collection of new listings.
 */
const CONCURRENCY = Number(process.env.INTELLIGENCE_CONCURRENCY ?? 2);

export function startIntelligenceWorker(): Worker | null {
  const connection = getRedis();
  if (!connection) {
    console.error(
      "REDIS_URL is not set. Run extraction directly with `npm run pipeline -- --extract` instead.",
    );
    return null;
  }

  const worker = new Worker(
    QUEUE_NAMES.intelligence,
    async (job: Job<JobPayloads[typeof QUEUE_NAMES.intelligence]>) => {
      const { opportunityIds, force, rulesOnly } = job.data;

      const result = await extractByIds(opportunityIds, { force, rulesOnly });

      return {
        processed: result.processed,
        extracted: result.extracted,
        skipped: result.skipped,
        failed: result.failed,
        queuedForReview: result.queuedForReview,
        requested: opportunityIds.length,
        extractionVersion: EXTRACTION_VERSION,
      };
    },
    {
      connection,
      concurrency: CONCURRENCY,
      prefix: QUEUE_PREFIX,
      ...WORKER_TUNING,
    },
  );

  worker.on("completed", (job, result) => {
    if (!result) return;
    console.log(
      `[intelligence] ${result.requested} requested: ` +
        `${result.extracted} extracted, ${result.skipped} unchanged, ` +
        `${result.failed} failed, ${result.queuedForReview} to review`,
    );
  });

  worker.on("failed", (job, error) => {
    console.error(
      `[intelligence] job ${job?.id ?? "?"} failed ` +
        `(attempt ${job?.attemptsMade ?? 0}):`,
      error.message,
    );
  });

  // A stalled job was reclaimed from a worker that stopped renewing its
  // lock — a crash, or a blocked event loop. Worth a line either way.
  worker.on("stalled", (jobId) => {
    console.warn(`[intelligence] job ${jobId} stalled and was requeued`);
  });

  worker.on("error", (error) => {
    console.error("[intelligence] worker error:", error.message);
  });

  return worker;
}

/**
 * Queues the extraction backlog.
 *
 * Runs in the same process as the extraction worker, but on its own queue
 * so that a worker from a previous release cannot pick up a job shape it
 * does not understand — see the note on QUEUE_NAMES.extractionSweep.
 *
 * Concurrency 1: two concurrent sweeps would scan the same catalog rows
 * and select the same listings. The deterministic job ids would stop that
 * becoming duplicate extraction, but the scans themselves are pure waste.
 */
export function startExtractionSweepWorker(): Worker | null {
  const connection = getRedis();
  if (!connection) return null;

  const worker = new Worker(
    QUEUE_NAMES.extractionSweep,
    async (job: Job<JobPayloads[typeof QUEUE_NAMES.extractionSweep]>) => {
      const result = await sweepExtraction({
        batchSize: job.data?.batchSize,
        maxBatches: job.data?.maxBatches,
      });

      /**
       * `pending` is what this scan found, which is capped. Saying
       * "1000 pending" when the scan ceiling is 1000 and the real
       * backlog is 6,500 would read as progress that is not there, so
       * a capped result says so.
       */
      console.log(
        result.skippedReason
          ? `[sweep] ${result.skippedReason}`
          : `[sweep] found ${result.pending}${result.atScanCeiling ? "+ (scan ceiling)" : ""}` +
            ` — queued ${result.queued} listing(s) in ${result.batches} batch(es)`,
      );

      return result;
    },
    {
      connection,
      concurrency: 1,
      prefix: QUEUE_PREFIX,
      ...WORKER_TUNING,
    },
  );

  worker.on("failed", (_job, error) => {
    console.error("[sweep] failed:", error.message);
  });

  worker.on("error", (error) => {
    console.error("[sweep] worker error:", error.message);
  });

  return worker;
}
