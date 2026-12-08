/**
 * Worker entrypoint.
 *
 *   npm run worker
 *
 * Requires REDIS_URL. Without it the ingestion engine still works — use
 * `npm run ingest` to run a sync directly.
 */
import "dotenv/config";

import {
  startDiscoveryWorker,
  startExpiryWorker,
  startIngestionWorker,
} from "../src/server/workers/ingestion-worker";
import { startIntelligenceWorker } from "../src/server/workers/intelligence-worker";
import { startLinkCheckWorker } from "../src/server/workers/link-worker";
import { closeQueues, isQueueEnabled, scheduleAllSources } from "../src/server/queue";

async function main() {
  if (!isQueueEnabled()) {
    console.error(
      "REDIS_URL is not set.\n" +
        "The ingestion engine does not require a queue — run `npm run ingest -- --all` instead.\n" +
        "Set REDIS_URL to run sources on a schedule.",
    );
    process.exit(1);
  }

  const { scheduled, skipped } = await scheduleAllSources();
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
    // Application links go stale silently; nothing else notices.
    startLinkCheckWorker(),
  ].filter((w) => w !== null);

  console.log(`\n${workers.length} worker(s) running. Ctrl+C to stop.`);

  const shutdown = async () => {
    console.log("\nShutting down...");
    await Promise.all(workers.map((w) => w!.close()));
    await closeQueues();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error("Worker failed to start:", error);
  process.exit(1);
});
