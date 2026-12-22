import "server-only";

import { Worker, type Job } from "bullmq";

import { PromotionBlockedError } from "@/server/discovery/leads";
import { createHttpClient } from "@/server/ingestion/http";
import { createSafeHttpClient } from "@/server/net/safe-http-client";
import { runExpiry, runSync } from "@/server/ingestion/pipeline";
import { getConnector } from "@/server/ingestion/registry";
import { createStore } from "@/server/ingestion/store";
import {
  detectAtsDetailed,
  type DiscoveryOutcome,
} from "@/server/ingestion/discovery/ats-detect";
import {
  discoverCompanies,
  isSerpApiConfigured,
} from "@/server/ingestion/discovery/serpapi";
import {
  discoverFromReddit,
  getRedditToken,
  isRedditConfigured,
} from "@/server/ingestion/discovery/reddit";
import {
  sweepExtraction,
  type SweepResult,
} from "@/server/pipeline/extraction-sweep";
import {
  QUEUE_NAMES,
  QUEUE_PREFIX,
  WORKER_TUNING,
  getRedis,
  type JobPayloads,
} from "@/server/queue";

/**
 * Worker process. Run with `npm run worker`.
 *
 * Concurrency is deliberately low: these jobs are IO-bound against other
 * people's APIs, and the per-source rate limiter already serialises requests
 * within a run. Raising this would mostly increase the chance of being
 * rate-limited.
 */
const CONCURRENCY = Number(process.env.INGESTION_CONCURRENCY ?? 2);

export function startIngestionWorker(): Worker | null {
  const connection = getRedis();
  if (!connection) {
    console.error(
      "REDIS_URL is not set. The worker has nothing to connect to; use `npm run ingest` to run a sync directly.",
    );
    return null;
  }

  const worker = new Worker(
    QUEUE_NAMES.ingestion,
    async (job: Job<JobPayloads[typeof QUEUE_NAMES.ingestion]>) => {
      const { sourceId, boardIdentifiers, limitPerBoard } = job.data;
      const store = await createStore();

      const result = await runSync({
        sourceId,
        store,
        boardIdentifiers,
        limitPerBoard,
      });

      /**
       * Hand the new listings to extraction.
       *
       * This worker called `runSync` and stopped. `runSync` persists
       * listings and nothing more, so every listing it created sat
       * unextracted — the queue was empty not because the worker was
       * down but because nobody ever filled it.
       *
       * The sweep is reused rather than enqueuing `result`'s ids directly,
       * because it reads what *currently* needs extraction: the rows just
       * created, plus anything still outstanding from an earlier run.
       * Failing here must not fail the sync — the listings are already
       * persisted and applyable, and the scheduled sweep will catch them.
       */
      let extraction: SweepResult | { error: string };
      try {
        extraction = await sweepExtraction();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[ingestion] could not queue extraction: ${message}`);
        extraction = { error: message };
      }

      // Surfacing the counts in the job return value makes BullMQ's own UI
      // useful without a separate dashboard query.
      return { ...result, extraction };
    },
    {
      connection,
      concurrency: CONCURRENCY,
      prefix: QUEUE_PREFIX,
      ...WORKER_TUNING,
    },
  );

  worker.on("failed", (job, error) => {
    console.error(
      `[ingestion] ${job?.data?.sourceId ?? "unknown"} failed ` +
        `(attempt ${job?.attemptsMade ?? 0} of ${job?.opts?.attempts ?? 1}):`,
      error.message,
    );
  });

  worker.on("stalled", (jobId) => {
    console.warn(`[ingestion] job ${jobId} stalled and was requeued`);
  });

  worker.on("error", (error) => {
    console.error("[ingestion] worker error:", error.message);
  });

  worker.on("completed", (job, result) => {
    console.log(
      `[ingestion] ${job.data.sourceId}: ${result.status} — created ${result.itemsCreated}, updated ${result.itemsUpdated}, closed ${result.itemsClosed}`,
    );
  });

  return worker;
}

export function startExpiryWorker(): Worker | null {
  const connection = getRedis();
  if (!connection) return null;

  return new Worker(
    QUEUE_NAMES.expiry,
    async () => {
      const store = await createStore();
      const expired = await runExpiry(store);
      console.log(`[expiry] moved ${expired} listing(s) to EXPIRED`);
      return { expired };
    },
    { connection, concurrency: 1, prefix: QUEUE_PREFIX, ...WORKER_TUNING },
  );
}

/**
 * How many newly discovered boards one discovery run may register.
 *
 * Discovery used to end at the `DiscoveredCompany` table: leads were
 * found, probed, written down, and then nothing happened to them unless a
 * human opened the admin page and clicked promote. So a "discovery"
 * source could run for months and contribute exactly zero listings, which
 * is both the opposite of what it is for and indistinguishable from it
 * being broken.
 *
 * Promoting automatically closes that loop, but it is also the one step
 * here that writes something the scheduler will act on forever after, so
 * it is capped. A run that suddenly finds four hundred boards is far more
 * likely to be a changed search result page than four hundred new
 * employers, and the cap turns that into a slow ramp instead of a flood.
 * Anything above the cap stays on file and is promoted by the next run.
 */
const MAX_PROMOTIONS_PER_RUN = 25;

/**
 * Turn one verified lead into a real board, once.
 *
 * Returns whether it promoted. A lead that was already promoted is left
 * alone — `recordDiscoveredCompany` upserts on the careers URL, so a
 * rediscovered company comes back with its original `promotedAt` and does
 * not get a second board.
 *
 * A lead the store's guard refuses is left pending, not treated as a
 * failure: "this match is not proven enough to register" is a normal
 * outcome of discovery, and failing the whole run over it would mean one
 * ambiguous company discarded every other lead found alongside it.
 */
async function promoteLead(
  store: Awaited<ReturnType<typeof createStore>>,
  ref: { id: string; promotedAt: string | null },
  promotedSoFar: number,
  warnings: string[],
): Promise<boolean> {
  if (ref.promotedAt !== null) return false;
  if (promotedSoFar >= MAX_PROMOTIONS_PER_RUN) return false;

  try {
    const board = await store.promoteDiscoveredCompany(ref.id);
    return board !== null;
  } catch (error) {
    if (error instanceof PromotionBlockedError) {
      warnings.push(`Lead held for review (${error.blocker}): ${error.message}`);
      return false;
    }
    throw error;
  }
}

export function startDiscoveryWorker(): Worker | null {
  const connection = getRedis();
  if (!connection) return null;

  return new Worker(
    QUEUE_NAMES.discovery,
    async (job: Job<JobPayloads[typeof QUEUE_NAMES.discovery]>) => {
      const store = await createStore();
      const http = createHttpClient({ minIntervalMs: 2000 });

      const probe = async (sourceId: string, boardId: string) => {
        const connector = getConnector(sourceId);
        if (!connector?.probeBoard) return { ok: false };
        return connector.probeBoard(boardId, http);
      };

      if (job.data.via === "serpapi") {
        if (!isSerpApiConfigured()) {
          throw new Error("SERPAPI_KEY is not set; discovery cannot run.");
        }

        const { leads, warnings } = await discoverCompanies({
          http,
          queries: job.data.queries,
        });

        let recorded = 0;
        let promoted = 0;
        for (const lead of leads) {
          // Only record leads whose board actually answers — an unverified
          // guess would create a board that fails on every sync.
          const verified = lead.detectedAts && lead.detectedBoardId
            ? await probe(lead.detectedAts, lead.detectedBoardId)
            : { ok: false };
          if (!verified.ok) continue;

          const ref = await store.recordDiscoveredCompany({
            ...lead,
            discoveredVia: "serpapi",
            evidence: lead.evidence,
          });
          recorded++;
          if (await promoteLead(store, ref, promoted, warnings)) promoted++;
        }

        return { found: leads.length, recorded, promoted, warnings };
      }

      if (!isRedditConfigured()) {
        throw new Error(
          "REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET are not set; discovery cannot run.",
        );
      }

      const token = await getRedditToken();
      const { leads, warnings } = await discoverFromReddit({
        http,
        token,
        subreddits: job.data.subreddits,
      });

      let recorded = 0;
      let promoted = 0;
      for (const lead of leads) {
        const verified = await probe(lead.detectedAts, lead.detectedBoardId);
        if (!verified.ok) continue;

        const ref = await store.recordDiscoveredCompany({
          name: lead.detectedBoardId,
          careersUrl: lead.careersUrl,
          detectedAts: lead.detectedAts,
          detectedBoardId: lead.detectedBoardId,
          confidence: lead.confidence,
          discoveredVia: "reddit",
          evidence: lead.evidence,
        });
        recorded++;
        if (await promoteLead(store, ref, promoted, warnings)) promoted++;
      }

      return { found: leads.length, recorded, promoted, warnings };
    },
    { connection, concurrency: 1, prefix: QUEUE_PREFIX, ...WORKER_TUNING },
  );
}

/**
 * Resolve one careers URL to a board, outside the queue.
 *
 * Two clients, on purpose. The careers page is a URL somebody typed, so it
 * is fetched through the SSRF-guarded client — without that, submitting
 * `http://169.254.169.254/latest/meta-data/iam/security-credentials/`
 * made the server read its own cloud credentials and hand back whatever
 * the detector found in them.
 *
 * The board probe that follows goes to a hardcoded ATS host, and keeps the
 * ordinary client for its retries and rate limiting.
 *
 * Returns the full classification rather than a board or nothing: this is
 * the interactive path, where the operator is owed the actual reason.
 */
export async function discoverOne(careersUrl: string): Promise<DiscoveryOutcome> {
  const probeClient = createHttpClient({ minIntervalMs: 500 });
  const pageClient = createSafeHttpClient();

  return detectAtsDetailed(careersUrl, pageClient, async (sourceId, boardId) => {
    /*
     * A probe only ever reads. It asks the connector whether the board it
     * was handed answers, and the connector's `probeBoard` is a GET
     * against that ATS's public API — it cannot register a source, enable
     * a connector, or touch source health. An unimplemented connector, or
     * one with no probe, reports `ok: false` rather than being treated as
     * confirmation.
     */
    const connector = getConnector(sourceId);
    if (!connector?.probeBoard) return { ok: false };
    return connector.probeBoard(boardId, probeClient);
  });
}
