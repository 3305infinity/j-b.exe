import "server-only";

import { createCatalog } from "@/server/catalog";
import { EXTRACTION_VERSION } from "@/server/intelligence/extract";
import { QUEUE_NAMES, enqueue, getQueue } from "@/server/queue";

/**
 * Finds listings that still need extraction and queues them.
 *
 * ## Why this exists
 *
 * Extraction had no scheduled producer at all. `runUnifiedPipeline` enqueues
 * it, but nothing in production calls that function — the scheduled worker
 * and `npm run ingest` both call `runSync` directly, and `runSync` only
 * persists listings. The sole remaining producer was the admin reprocess
 * endpoint, i.e. a human pressing a button.
 *
 * So the backlog was not caused by workers dying. A worker cannot fall
 * behind on work it is never given. Restarting them more reliably would
 * have left the queue exactly as empty as it was.
 *
 * This closes that gap, and doubles as the recovery path: it reads the
 * listings that still need extraction *now*, so anything interrupted by a
 * crash, a redeploy or a failed batch is picked up on the next pass without
 * any journal of what was in flight.
 */

/** Listings per queued batch. */
const BATCH_SIZE = Number(process.env.EXTRACTION_BATCH_SIZE ?? 50);

/** Batches queued per sweep, bounding how much one pass can enqueue. */
const MAX_BATCHES = Number(process.env.EXTRACTION_MAX_BATCHES ?? 20);

/**
 * Backpressure: skip the sweep while this many batches are still pending.
 *
 * Without it a sweep running every few minutes against a backlog that
 * drains more slowly would queue the same listings repeatedly, and the
 * queue would grow without bound while the catalog stood still.
 */
const MAX_PENDING_BATCHES = Number(process.env.EXTRACTION_MAX_PENDING ?? 40);

export interface SweepResult {
  /** Listings found still needing extraction (up to the scan ceiling). */
  pending: number;
  /**
   * True when the scan hit its ceiling, so `pending` is a floor on the
   * real backlog rather than the backlog itself.
   */
  atScanCeiling: boolean;
  /** Listings actually queued in this pass. */
  queued: number;
  batches: number;
  /** Set when the sweep deliberately did nothing. */
  skippedReason?: string;
}

export async function sweepExtraction(options?: {
  batchSize?: number;
  maxBatches?: number;
}): Promise<SweepResult> {
  const batchSize = Math.max(1, options?.batchSize ?? BATCH_SIZE);
  const maxBatches = Math.max(1, options?.maxBatches ?? MAX_BATCHES);

  const queue = getQueue(QUEUE_NAMES.intelligence);
  if (!queue) {
    return {
      pending: 0,
      atScanCeiling: false,
      queued: 0,
      batches: 0,
      skippedReason: "REDIS_URL is not set; extraction cannot be queued.",
    };
  }

  // Backpressure before reading the catalog: if the worker is still behind,
  // there is nothing useful to add and the read would be wasted.
  const [waiting, active, delayed] = await Promise.all([
    queue.getWaitingCount(),
    queue.getActiveCount(),
    queue.getDelayedCount(),
  ]);
  const inFlight = waiting + active + delayed;

  if (inFlight >= MAX_PENDING_BATCHES) {
    return {
      pending: 0,
      atScanCeiling: false,
      queued: 0,
      batches: 0,
      skippedReason:
        `${inFlight} batch(es) already queued, at or above the ` +
        `${MAX_PENDING_BATCHES} ceiling — letting the worker catch up.`,
    };
  }

  const catalog = await createCatalog();
  const needing = await catalog.findNeedingExtraction(
    EXTRACTION_VERSION,
    batchSize * maxBatches,
  );

  if (needing.length === 0) {
    return {
      pending: 0,
      atScanCeiling: false,
      queued: 0,
      batches: 0,
      skippedReason: "Nothing is awaiting extraction.",
    };
  }

  const room = MAX_PENDING_BATCHES - inFlight;
  let queued = 0;
  let batches = 0;

  for (let i = 0; i < needing.length && batches < room; i += batchSize) {
    const ids = needing.slice(i, i + batchSize);

    /**
     * A deterministic job id makes a re-queued batch a no-op.
     *
     * The sweep is driven by catalog state, not by a cursor, so two
     * overlapping passes naturally select the same listings. BullMQ drops
     * an add whose id already exists, which turns that overlap from
     * duplicated extraction work into nothing at all.
     *
     * Hyphen-separated, not colon-separated: BullMQ rejects a custom job
     * id containing a colon, because that is the Redis key separator. The
     * same restriction already applies to queue names. It throws at
     * enqueue time, so a colon here would have broken every sweep.
     */
    const jobId = `sweep-${EXTRACTION_VERSION}-${ids[0]}-${ids.length}`;

    const ok = await enqueue(
      QUEUE_NAMES.intelligence,
      { opportunityIds: ids },
      { jobId },
    );
    if (!ok) break;

    queued += ids.length;
    batches++;
  }

  return {
    pending: needing.length,
    atScanCeiling: needing.length >= batchSize * maxBatches,
    queued,
    batches,
  };
}
