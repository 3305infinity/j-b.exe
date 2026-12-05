import "server-only";

import { Worker, type Job } from "bullmq";

import { createHttpClient } from "@/server/ingestion/http";
import { runExpiry, runSync } from "@/server/ingestion/pipeline";
import { getConnector } from "@/server/ingestion/registry";
import { createStore } from "@/server/ingestion/store";
import { detectAts } from "@/server/ingestion/discovery/ats-detect";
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
  QUEUE_NAMES,
  QUEUE_PREFIX,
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

      // Surfacing the counts in the job return value makes BullMQ's own UI
      // useful without a separate dashboard query.
      return result;
    },
    { connection, concurrency: CONCURRENCY, prefix: QUEUE_PREFIX },
  );

  worker.on("failed", (job, error) => {
    console.error(
      `[ingestion] ${job?.data?.sourceId ?? "unknown"} failed:`,
      error.message,
    );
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
    { connection, concurrency: 1, prefix: QUEUE_PREFIX },
  );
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
        for (const lead of leads) {
          // Only record leads whose board actually answers — an unverified
          // guess would create a board that fails on every sync.
          const verified = lead.detectedAts && lead.detectedBoardId
            ? await probe(lead.detectedAts, lead.detectedBoardId)
            : { ok: false };
          if (!verified.ok) continue;

          await store.recordDiscoveredCompany({
            ...lead,
            discoveredVia: "serpapi",
            evidence: lead.evidence,
          });
          recorded++;
        }

        return { found: leads.length, recorded, warnings };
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
      for (const lead of leads) {
        const verified = await probe(lead.detectedAts, lead.detectedBoardId);
        if (!verified.ok) continue;

        await store.recordDiscoveredCompany({
          name: lead.detectedBoardId,
          careersUrl: lead.careersUrl,
          detectedAts: lead.detectedAts,
          detectedBoardId: lead.detectedBoardId,
          confidence: lead.confidence,
          discoveredVia: "reddit",
          evidence: lead.evidence,
        });
        recorded++;
      }

      return { found: leads.length, recorded, warnings };
    },
    { connection, concurrency: 1, prefix: QUEUE_PREFIX },
  );
}

/** Resolve one careers URL to a board, outside the queue. */
export async function discoverOne(careersUrl: string) {
  const http = createHttpClient({ minIntervalMs: 500 });
  return detectAts(careersUrl, http, async (sourceId, boardId) => {
    const connector = getConnector(sourceId);
    if (!connector?.probeBoard) return { ok: false };
    return connector.probeBoard(boardId, http);
  });
}
