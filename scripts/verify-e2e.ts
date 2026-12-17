/**
 * End-to-end verification of the complete pipeline.
 *
 *   npm run verify:e2e
 *
 * Walks the exact journey Phase 7 asks for, against real infrastructure and a
 * real ATS:
 *
 *   1. discover a real ATS board
 *   2. ingest its jobs
 *   3. confirm they are in PostgreSQL
 *   4. confirm they enter the intelligence queue (real Redis)
 *   5. confirm a worker processes them
 *   6. confirm extracted requirements are persisted
 *   7. open the product API
 *   8. retrieve a job with its intelligence
 *   9. verify the original application link resolves
 *
 * Requires DATABASE_URL, REDIS_URL, and a running dev server on
 * APP_URL (default http://localhost:3000). Hits the live internet for
 * steps 1, 2 and 9.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import IORedis from "ioredis";
import { Queue, Worker } from "bullmq";

import { PrismaCatalogRepository } from "../src/server/catalog/prisma-catalog";
import { detectAts } from "../src/server/ingestion/discovery/ats-detect";
import { createHttpClient } from "../src/server/ingestion/http";
import { runSync } from "../src/server/ingestion/pipeline";
import { getConnector } from "../src/server/ingestion/registry";
import { PrismaIngestionStore } from "../src/server/ingestion/store/prisma-store";
import { EXTRACTION_VERSION } from "../src/server/intelligence/extract";
import { processBatch } from "../src/server/intelligence/pipeline";
import { PrismaIntelligenceStore } from "../src/server/intelligence/store/prisma-store";
import { catalogJobToExtractionInput } from "../src/server/pipeline/orchestrator";

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";
const CAREERS_URL =
  process.env.E2E_CAREERS_URL ?? "https://job-boards.greenhouse.io/vercel";
const LIMIT = Number(process.env.E2E_LIMIT ?? 5);

let failures = 0;
let step = 0;

function pass(message: string, detail = "") {
  console.log(`  \x1b[32m✓\x1b[0m ${message}${detail ? `  \x1b[2m${detail}\x1b[0m` : ""}`);
}

function fail(message: string, detail = "") {
  failures++;
  console.log(`  \x1b[31m✗\x1b[0m ${message}${detail ? `  ${detail}` : ""}`);
}

function assert(condition: boolean, message: string, detail = "") {
  if (condition) pass(message, detail);
  else fail(message, detail);
  return condition;
}

function heading(title: string) {
  step++;
  console.log(`\n\x1b[1m${step}. ${title}\x1b[0m`);
}

const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  console.error(
    "\nDATABASE_URL and REDIS_URL are required. This verifies the real pipeline.\n",
  );
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: DATABASE_URL }),
});
const redis = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });

const ingestionStore = new PrismaIngestionStore(prisma);
const intelligenceStore = new PrismaIntelligenceStore(prisma);
const catalog = new PrismaCatalogRepository(prisma);

async function main() {
  console.log(`\n\x1b[1mEnd-to-end pipeline verification\x1b[0m`);
  console.log(`\x1b[2mdatabase: ${DATABASE_URL!.replace(/:[^:@]+@/, ":***@")}\x1b[0m`);
  console.log(`\x1b[2mredis:    ${REDIS_URL}\x1b[0m`);
  console.log(`\x1b[2mapp:      ${APP_URL}\x1b[0m`);

  await ingestionStore.seedRegistry();
  await intelligenceStore.seedSkills();

  /* ------------------------------------------------------------------ */
  heading("Discover a real ATS board");

  const http = createHttpClient({ minIntervalMs: 800 });

  const detection = await detectAts(CAREERS_URL, http, async (sourceId, boardId) => {
    const connector = getConnector(sourceId);
    if (!connector?.probeBoard) return { ok: false };
    return connector.probeBoard(boardId, http);
  });

  if (!detection) {
    fail("could not detect an ATS", CAREERS_URL);
    throw new Error("Discovery failed; cannot continue.");
  }

  assert(detection.verified === true, "board detected and probed live", `${detection.sourceId}/${detection.boardIdentifier}, ${detection.jobCount} jobs`);

  await ingestionStore.recordDiscoveredCompany({
    name: detection.boardIdentifier,
    careersUrl: CAREERS_URL,
    detectedAts: detection.sourceId,
    detectedBoardId: detection.boardIdentifier,
    confidence: detection.confidence,
    discoveredVia: "e2e",
    evidence: detection.evidence,
  });

  const lead = await prisma.discoveredCompany.findUnique({
    where: { careersUrl: CAREERS_URL },
  });
  assert(lead !== null, "discovery lead persisted to PostgreSQL");

  /* ------------------------------------------------------------------ */
  heading("Ingest its jobs");

  /*
   * Clear this board's previous jobs so the run genuinely exercises
   * create -> queue -> extract rather than hitting the idempotency path.
   * Scoped to the board under test; set E2E_KEEP=1 to verify against an
   * already-populated catalog instead.
   */
  if (process.env.E2E_KEEP !== "1") {
    const boardSlug = detection.boardIdentifier
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");

    const removed = await prisma.opportunity.deleteMany({
      where: {
        sources: { some: { sourceId: detection.sourceId } },
        company: { slug: boardSlug },
      },
    });
    if (removed.count > 0) {
      pass("cleared this board's previous jobs", `${removed.count} removed`);
    }
  }

  await ingestionStore.addBoard({
    sourceId: detection.sourceId,
    boardIdentifier: detection.boardIdentifier,
    companyName: detection.boardIdentifier,
    enabled: true,
  });

  const before = await prisma.opportunity.count();

  const sync = await runSync({
    sourceId: detection.sourceId,
    store: ingestionStore,
    boardIdentifiers: [detection.boardIdentifier],
    limitPerBoard: LIMIT,
  });

  assert(
    sync.status === "SUCCESS",
    "live ingestion succeeded",
    `fetched ${sync.itemsFetched}, created ${sync.itemsCreated}, unchanged ${sync.itemsUnchanged}`,
  );

  /* ------------------------------------------------------------------ */
  heading("Confirm they are in PostgreSQL");

  const after = await prisma.opportunity.count();
  assert(after >= before, "opportunity rows present", `${before} -> ${after}`);

  const sample = await prisma.opportunity.findFirst({
    where: { sources: { some: { sourceId: detection.sourceId } } },
    orderBy: { createdAt: "desc" },
    include: { sources: true, company: true },
  });

  if (!sample) {
    fail("no ingested job found in the database");
    throw new Error("Nothing persisted; cannot continue.");
  }

  pass("sample job", `"${sample.title}" @ ${sample.company.name}`);
  assert(sample.applicationUrl.startsWith("http"), "application URL persisted", sample.applicationUrl);
  assert(sample.sources.length > 0, "source reference persisted", `${sample.sources.length} ref(s)`);
  assert(
    sample.sources[0].rawPayload !== null,
    "raw source payload stored for re-processing",
  );

  /* ------------------------------------------------------------------ */
  heading("Confirm they enter the intelligence queue");

  /*
   * A Redis namespace of this run's own.
   *
   * The stage below enqueues one job and then asserts that *its* worker
   * drained it — which only holds if nothing else is consuming the queue.
   * In normal operation the persistent worker always is, so sharing the
   * production prefix made this suite pass or fail on whether a worker
   * happened to be running rather than on anything it set out to test.
   * It was worse than flaky in the other direction too: `drain` below
   * wiped whatever real extraction work was pending.
   *
   * Everything here is still real — a real Redis connection, a real
   * BullMQ queue, a real worker. Only the key prefix is private to the
   * run, which is what makes the result mean something.
   */
  const queuePrefix = `${process.env.QUEUE_PREFIX ?? "jbfinder"}:e2e`;

  const queue = new Queue("intelligence", {
    connection: redis,
    prefix: queuePrefix,
  });
  await queue.drain(true);

  const needing = await catalog.findNeedingExtraction(EXTRACTION_VERSION, 100);
  assert(
    needing.length > 0,
    "catalog reports jobs awaiting extraction",
    needing.length > 0
      ? `${needing.length} job(s)`
      : "0 — every job is already extracted and current (run without E2E_KEEP=1 for a clean pass)",
  );

  await queue.add("extract", { opportunityIds: needing, rulesOnly: true });
  const waiting = await queue.getWaitingCount();
  assert(waiting === 1, "job enqueued in real Redis", `${waiting} waiting`);

  /* ------------------------------------------------------------------ */
  heading("Confirm a worker processes them");

  let processed = 0;
  let failed = 0;

  const worker = new Worker(
    "intelligence",
    async (job: { data: { opportunityIds: string[]; rulesOnly?: boolean } }) => {
      const inputs = [];
      for (const id of job.data.opportunityIds) {
        const cj = await catalog.getById(id);
        if (cj) inputs.push(catalogJobToExtractionInput(cj));
      }
      const result = await processBatch(inputs, {
        store: intelligenceStore,
        rulesOnly: job.data.rulesOnly,
      });
      /*
       * Every outcome, not just the happy ones. Summing extracted and
       * skipped silently drops `failed`, which made a batch where half
       * the extractions failed report as "the worker did not drain the
       * queue" — pointing the reader at the queue when the problem was
       * in extraction. Failures get their own assertion below.
       */
      processed = result.processed;
      failed = result.failed;
      return result;
    },
    {
      connection: redis,
      concurrency: 1,
      prefix: queuePrefix,
    },
  );

  /*
   * Budgeted per job rather than as a flat minute. Rules-only extraction
   * is a couple of round trips per listing, so against a hosted database
   * a hundred of them takes minutes, not seconds — the old flat 60s could
   * not pass on a remote Postgres however healthy the pipeline was, and
   * reported it as a worker fault.
   */
  const budgetMs = Math.max(60_000, needing.length * 3_000);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `worker timed out after ${Math.round(budgetMs / 1000)}s (${processed}/${needing.length} processed)`,
          ),
        ),
      budgetMs,
    );
    worker.on("completed", () => {
      clearTimeout(timer);
      resolve();
    });
    worker.on("failed", (_j, e) => {
      clearTimeout(timer);
      reject(e);
    });
  });

  await worker.close();
  await queue.close();

  assert(
    processed === needing.length,
    "worker drained the queue",
    `${processed}/${needing.length} job(s) processed`,
  );
  assert(
    failed === 0,
    "every listing extracted without error",
    failed === 0 ? `${processed} job(s)` : `${failed} extraction(s) failed`,
  );

  /* ------------------------------------------------------------------ */
  heading("Confirm extracted requirements are persisted");

  const intelCount = await prisma.jobIntelligence.count();
  assert(intelCount > 0, "intelligence rows in PostgreSQL", `${intelCount} row(s)`);

  const fieldCount = await prisma.extractedField.count();
  assert(fieldCount > 0, "evidence rows in ExtractedField", `${fieldCount} row(s)`);

  const historyCount = await prisma.extractionHistory.count();
  assert(historyCount > 0, "extraction history recorded", `${historyCount} row(s)`);

  const withSkills = await prisma.jobSkill.count();
  pass("skill rows persisted", `${withSkills} row(s)`);

  const extracted = await catalog.getById(sample.id);
  assert(
    extracted?.intelligenceStatus !== "NOT_EXTRACTED",
    "the sample job now has intelligence",
    extracted?.intelligenceStatus,
  );

  /* ------------------------------------------------------------------ */
  heading("Open the product API");

  let listResponse: Response;
  try {
    listResponse = await fetch(`${APP_URL}/api/opportunities?limit=5`);
  } catch {
    fail(
      "product API unreachable",
      `Start the dev server first: npm run dev (expected at ${APP_URL})`,
    );
    throw new Error("App not running.");
  }

  assert(listResponse.ok, "GET /api/opportunities responded", `HTTP ${listResponse.status}`);

  const list = (await listResponse.json()) as {
    pagination: { total: number };
    items: { id: string; title: string; applicationUrl: string; intelligenceStatus: string }[];
  };

  assert(
    list.pagination.total > 0,
    "product API returns ingested jobs",
    `${list.pagination.total} total`,
  );
  assert(
    list.items.every((i) => i.applicationUrl.startsWith("http")),
    "every listed job carries a real application URL",
  );

  /* ------------------------------------------------------------------ */
  heading("Retrieve a job with its intelligence");

  const target = list.items.find((i) => i.intelligenceStatus !== "NOT_EXTRACTED") ?? list.items[0];

  const detailResponse = await fetch(`${APP_URL}/api/opportunities/${target.id}`);
  assert(detailResponse.ok, "GET /api/opportunities/[id] responded", `HTTP ${detailResponse.status}`);

  const detail = (await detailResponse.json()) as {
    title: string;
    applicationUrl: string;
    description: { text: string | null };
    intelligenceStatus: string;
    intelligence: {
      requiredSkills: { name: string }[];
      eligibility: Record<string, { value: unknown; snippet: string | null }>;
      compensation: { kind: string };
    } | null;
    sources: { sourceId: string; externalUrl: string }[];
  };

  pass("retrieved", `"${detail.title}"`);
  assert(detail.description.text !== null, "original description preserved end to end");
  assert(detail.sources.length > 0, "source references exposed by the API");
  assert(
    detail.intelligence !== null,
    "intelligence attached to the product response",
    detail.intelligenceStatus,
  );

  if (detail.intelligence) {
    pass(
      "required skills",
      detail.intelligence.requiredSkills.map((s) => s.name).join(", ") || "(none stated)",
    );
    pass("compensation", detail.intelligence.compensation.kind);

    const evidenced = Object.entries(detail.intelligence.eligibility).filter(
      ([, f]) => f.value !== null,
    );
    pass(
      "eligibility fields with a value",
      evidenced.length > 0
        ? evidenced.map(([k]) => k).join(", ")
        : "none stated by this employer",
    );
    assert(
      evidenced.every(([, f]) => f.snippet !== null || f.value === null),
      "every stated eligibility value carries its evidence snippet",
    );
  }

  /* ------------------------------------------------------------------ */
  heading("Verify the original application link resolves");

  const applyUrl = detail.applicationUrl;
  pass("link", applyUrl);

  try {
    const head = await fetch(applyUrl, {
      method: "GET",
      redirect: "follow",
      headers: { "User-Agent": "JBFinderJobAggregator/0.1 (link check)" },
    });
    assert(
      head.status < 400,
      "application link resolves on the live internet",
      `HTTP ${head.status}`,
    );
  } catch (error) {
    fail(
      "application link could not be fetched",
      error instanceof Error ? error.message : String(error),
    );
  }
}

main()
  .then(async () => {
    await prisma.$disconnect();
    await redis.quit();
    console.log(
      failures === 0
        ? `\n\x1b[32mEnd-to-end pipeline verified.\x1b[0m All ${step} stages passed against real PostgreSQL, real Redis and a live ATS.\n`
        : `\n\x1b[31m${failures} check(s) failed.\x1b[0m\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch(async (error) => {
    await prisma.$disconnect().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    console.error(`\n\x1b[31mE2E failed:\x1b[0m`, error.message ?? error);
    process.exit(1);
  });
