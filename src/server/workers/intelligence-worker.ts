import "server-only";

import { Worker, type Job } from "bullmq";

import { EXTRACTION_VERSION } from "@/server/intelligence/extract";
import { extractByIds } from "@/server/pipeline/orchestrator";
import {
  QUEUE_NAMES,
  QUEUE_PREFIX,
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
    { connection, concurrency: CONCURRENCY, prefix: QUEUE_PREFIX },
  );

  worker.on("completed", (job, result) => {
    console.log(
      `[intelligence] ${result.requested} requested: ` +
        `${result.extracted} extracted, ${result.skipped} unchanged, ` +
        `${result.failed} failed, ${result.queuedForReview} to review`,
    );
  });

  worker.on("failed", (_job, error) => {
    console.error("[intelligence] batch failed:", error.message);
  });

  return worker;
}
