import { createCatalog } from "@/server/catalog";
import type { CatalogJob, CatalogRepository } from "@/server/catalog/types";
import { runSync, type SyncResult } from "@/server/ingestion/pipeline";
import { createStore } from "@/server/ingestion/store";
import {
  EXTRACTION_VERSION,
  type ExtractionInput,
} from "@/server/intelligence/extract";
import { processBatch, type BatchResult } from "@/server/intelligence/pipeline";
import { createIntelligenceStore } from "@/server/intelligence/store";
import { QUEUE_NAMES, enqueue, isQueueEnabled } from "@/server/queue";

/**
 * The unified pipeline.
 *
 *   ATS discovery -> ingestion -> persistent store -> catalog
 *      -> extraction queue -> normalisation -> product APIs
 *
 * This module is the seam between the two engines. It deliberately contains
 * no ingestion logic and no extraction logic: it calls `runSync` and
 * `processBatch` exactly as they already exist, and does the one thing
 * neither could do alone — hand the first's output to the second.
 *
 * Both engines keep their own guarantees untouched:
 *  - a failed board sync still cannot close the catalog
 *  - a failed extraction still cannot remove a job
 */

/** Maps a persisted catalog job into the extractor's input shape. */
export function catalogJobToExtractionInput(job: CatalogJob): ExtractionInput {
  return {
    opportunityId: job.id,
    title: job.title,
    // The description the source actually published, preserved end to end.
    descriptionText: job.descriptionText,
    descriptionHtml: job.descriptionHtml,
    applicationUrl: job.applicationUrl,
    source: {
      skills: job.skills,
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      salaryCurrency: job.salaryCurrency,
      salaryPeriod: job.salaryPeriod,
      salaryRaw: job.salaryRaw,
      workMode: job.mode === "UNKNOWN" ? null : job.mode,
      employmentType: null,
      location: job.location,
      deadline: job.deadline,
    },
  };
}

export interface PipelineOptions {
  sourceId: string;
  boardIdentifiers?: string[];
  limitPerBoard?: number;
  /**
   * Run extraction inline instead of queueing.
   *
   * Queueing is the default whenever Redis is configured, so a slow or
   * unavailable model can never hold up ingestion.
   */
  inlineExtraction?: boolean;
  rulesOnly?: boolean;
  force?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onLog?: (level: string, message: string, context?: unknown) => void;
}

export interface PipelineResult {
  sync: SyncResult;
  /** Job ids handed to extraction. */
  enqueuedIds: string[];
  /** True when the ids went to Redis rather than running inline. */
  queued: boolean;
  extraction: BatchResult | null;
  /** Set when extraction could not be started at all. */
  extractionSkippedReason?: string;
  catalogTotal: number;
}

/**
 * Runs one source end to end: ingest, then extract whatever that produced.
 *
 * Extraction targets are read back from the catalog rather than taken from
 * the sync result, so the ids are guaranteed to be rows that actually
 * persisted. If ingestion succeeded but extraction cannot run, the jobs are
 * still in the catalog and still applyable — extraction is additive.
 */
export async function runUnifiedPipeline(
  options: PipelineOptions,
): Promise<PipelineResult> {
  const {
    sourceId,
    boardIdentifiers,
    limitPerBoard,
    inlineExtraction,
    rulesOnly,
    force,
    fetchImpl,
    signal,
    onLog,
  } = options;

  const ingestionStore = await createStore();
  const catalog = await createCatalog();

  /* --- 1. ingestion, untouched --------------------------------------- */
  const sync = await runSync({
    sourceId,
    store: ingestionStore,
    boardIdentifiers,
    limitPerBoard,
    fetchImpl,
    signal,
    onLog,
  });

  /* --- 2. find what needs extracting ---------------------------------- */
  // Reading from the catalog means we only ever try to extract rows that
  // really persisted, and it naturally picks up anything left over from a
  // previous run that failed midway.
  const needing = await catalog.findNeedingExtraction(EXTRACTION_VERSION, 500);

  const stats = await catalog.stats();

  if (needing.length === 0) {
    return {
      sync,
      enqueuedIds: [],
      queued: false,
      extraction: null,
      extractionSkippedReason: "Nothing is awaiting extraction",
      catalogTotal: stats.total,
    };
  }

  /* --- 3. hand off to extraction -------------------------------------- */
  const useQueue = !inlineExtraction && isQueueEnabled();

  if (useQueue) {
    await enqueue(QUEUE_NAMES.intelligence, {
      opportunityIds: needing,
      force,
      rulesOnly,
    });

    return {
      sync,
      enqueuedIds: needing,
      queued: true,
      extraction: null,
      catalogTotal: stats.total,
    };
  }

  const extraction = await extractByIds(needing, {
    catalog,
    rulesOnly,
    force,
  });

  return {
    sync,
    enqueuedIds: needing,
    queued: false,
    extraction,
    extractionSkippedReason: isQueueEnabled()
      ? undefined
      : "REDIS_URL not set; extraction ran inline",
    catalogTotal: stats.total,
  };
}

/**
 * Extracts a specific set of catalog jobs.
 *
 * Shared by the inline path and the queue worker so both behave identically.
 */
export async function extractByIds(
  ids: string[],
  options: {
    catalog?: CatalogRepository;
    rulesOnly?: boolean;
    force?: boolean;
  } = {},
): Promise<BatchResult> {
  const catalog = options.catalog ?? (await createCatalog());
  const intelligenceStore = await createIntelligenceStore();

  const inputs: ExtractionInput[] = [];

  for (const id of ids) {
    const job = await catalog.getById(id);
    // A job that vanished between enqueue and processing is skipped, not an
    // error — lifecycle changes are expected.
    if (job) inputs.push(catalogJobToExtractionInput(job));
  }

  return processBatch(inputs, {
    store: intelligenceStore,
    rulesOnly: options.rulesOnly,
    force: options.force,
  });
}

/**
 * Drains the extraction backlog: anything with no intelligence or a stale
 * version. Safe to run on a timer — unchanged descriptions are skipped by
 * content hash, so repeat runs are cheap.
 */
export async function drainExtractionBacklog(
  options: { limit?: number; rulesOnly?: boolean; force?: boolean } = {},
): Promise<{ found: number; result: BatchResult | null }> {
  const catalog = await createCatalog();
  const ids = await catalog.findNeedingExtraction(
    EXTRACTION_VERSION,
    options.limit ?? 200,
  );

  if (ids.length === 0) return { found: 0, result: null };

  return {
    found: ids.length,
    result: await extractByIds(ids, {
      catalog,
      rulesOnly: options.rulesOnly,
      force: options.force,
    }),
  };
}
