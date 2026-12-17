/**
 * Integration tests against REAL PostgreSQL and REAL Redis.
 *
 * This suite deliberately refuses to run without both. Phase 7's guarantees —
 * atomic persistence, idempotent sync, lifecycle preservation, automatic
 * extraction — are only meaningful against real infrastructure, so there is
 * no in-memory fallback here by design.
 *
 *   docker run -d --name jbfinder-pg -e POSTGRES_PASSWORD=jbfinder \
 *     -e POSTGRES_USER=jbfinder -e POSTGRES_DB=jbfinder -p 5432:5432 postgres:16-alpine
 *   docker run -d --name jbfinder-redis -p 6379:6379 redis:7-alpine
 *   npx prisma migrate deploy
 *   npm run verify:integration
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import IORedis from "ioredis";
import { Queue, Worker } from "bullmq";

import { PrismaCatalogRepository } from "../src/server/catalog/prisma-catalog";
import { runSync } from "../src/server/ingestion/pipeline";
import { PrismaIngestionStore } from "../src/server/ingestion/store/prisma-store";
import { EXTRACTION_VERSION } from "../src/server/intelligence/extract";
import { processBatch } from "../src/server/intelligence/pipeline";
import { PrismaIntelligenceStore } from "../src/server/intelligence/store/prisma-store";
import { catalogJobToExtractionInput } from "../src/server/pipeline/orchestrator";

let failures = 0;
let checks = 0;

function check(name: string, condition: boolean, detail = "") {
  checks++;
  if (condition) console.log(`  PASS  ${name}`);
  else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

/* -------------------------------------------------------------------------- */

const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;

if (!DATABASE_URL || !REDIS_URL) {
  console.error(
    "\nDATABASE_URL and REDIS_URL are both required.\n" +
      "This suite tests real infrastructure and will not fall back to in-memory stores.\n" +
      "See the header of this file for the docker commands.\n",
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

/** A stub ATS feed, so the test controls exactly what ingestion sees. */
function greenhouseFeed(
  jobs: { id: number; title: string; location: string; content: string }[],
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes("greenhouse.io")) {
      return new Response("not found", { status: 404 });
    }
    return new Response(
      JSON.stringify({
        jobs: jobs.map((j) => ({
          id: j.id,
          title: j.title,
          absolute_url: `https://job-boards.greenhouse.io/inttest/jobs/${j.id}`,
          location: { name: j.location },
          content: j.content
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;"),
          first_published: "2026-11-01T10:00:00-04:00",
        })),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

const DESCRIPTION_V1 = `About the role
We are hiring a Platform Engineering Intern.

Requirements:
- Pursuing a B.Tech in CSE or IT
- Graduating in the 2027 batch
- Minimum CGPA of 7.5
- No active backlogs
- Strong knowledge of Kubernetes and Docker

Preferred qualifications:
- Exposure to PostgreSQL

Compensation: Stipend of INR 55,000 per month.
Duration: 6 months`;

const DESCRIPTION_V2 = DESCRIPTION_V1.replace(
  "Minimum CGPA of 7.5",
  "Minimum CGPA of 8.5",
).replace("2027 batch", "2028 batch");

const TEST_EXTERNAL_IDS = ["9001", "9002", "MULTI1", "SUFFIX1"];
const TEST_COMPANY_SLUGS = [
  "integration-test-org",
  // Earlier slugs, so a rerun after a rename still starts clean.
  "integration",
  "integration-co",
  // The legal-suffix fixture, under both the right slug and the wrong
  // one the old code would have produced.
  "suffixfix",
  "suffixfix-technologies-private-limited",
];

/**
 * Removes only this suite's data.
 *
 * Keyed off the source external ids rather than the company, because company
 * slugs are derived (legal suffixes are stripped) and a rename would
 * otherwise orphan rows that the next run then matches against.
 */
async function cleanup() {
  await prisma.opportunity.deleteMany({
    where: {
      OR: [
        { sources: { some: { externalId: { in: TEST_EXTERNAL_IDS } } } },
        { company: { slug: { in: TEST_COMPANY_SLUGS } } },
      ],
    },
  });
  await prisma.sourceBoard.deleteMany({
    where: { boardIdentifier: { in: ["inttest", "inttest-multi", "inttest-dead"] } },
  });
  await prisma.company.deleteMany({
    where: { slug: { in: TEST_COMPANY_SLUGS } },
  });
}

async function main() {
  /* ====================================================================== */
  section("Infrastructure");

  const version = await prisma.$queryRaw<{ version: string }[]>`SELECT version()`;
  check(
    "connected to a real PostgreSQL server",
    version[0]?.version?.includes("PostgreSQL") === true,
    version[0]?.version?.slice(0, 40),
  );

  const pong = await redis.ping();
  check("connected to a real Redis server", pong === "PONG", pong);

  const tables = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*) as count FROM pg_tables WHERE schemaname = 'public'`;
  check(
    "schema is migrated",
    Number(tables[0].count) >= 18,
    `${tables[0].count} tables`,
  );

  await cleanup();
  await ingestionStore.seedRegistry();
  await intelligenceStore.seedSkills();

  const skillCount = await prisma.skill.count();
  check("skill taxonomy is persisted", skillCount > 50, `${skillCount} skills`);

  const sourceCount = await prisma.source.count();
  check("source registry is persisted", sourceCount >= 15, `${sourceCount} sources`);

  /* ====================================================================== */
  section("Ingestion writes persistent records");

  await ingestionStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "inttest",
    companyName: "Integration Test Org",
    enabled: true,
  });

  const feedV1 = greenhouseFeed([
    { id: 9001, title: "Platform Engineering Intern", location: "Bengaluru", content: DESCRIPTION_V1 },
    { id: 9002, title: "Backend Engineer", location: "Remote", content: "We need a Go developer." },
  ]);

  const sync1 = await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest"],
    fetchImpl: feedV1,
  });

  check("sync succeeds", sync1.status === "SUCCESS", sync1.error);
  check("two jobs created", sync1.itemsCreated === 2, String(sync1.itemsCreated));

  const persisted = await prisma.opportunity.count({
    where: { company: { slug: "integration-test-org" } },
  });
  check("rows exist in PostgreSQL", persisted === 2, String(persisted));

  /*
   * One employer, one Company row — whichever path reaches it first.
   *
   * Registering a board and ingesting a listing used to normalise the
   * company name differently: the board path kept legal suffixes, the
   * ingestion path stripped them. Any employer called "… Technologies"
   * or "… Private Limited" therefore became two rows, the board on one
   * and every listing on the other, with nothing joining them. HCL
   * Technologies is where it was found, during the first careers crawl.
   */
  const suffixBoard = await ingestionStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "inttest-suffix",
    companyName: "SuffixFix Technologies Private Limited",
    enabled: true,
  });

  await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest-suffix"],
    fetchImpl: greenhouseFeed([
      {
        id: "SUFFIX1" as unknown as number,
        title: "Suffix Platform Engineer",
        location: "Pune",
        content: "<p>Work on platform services.</p>",
      },
    ]),
  });

  const suffixCompanies = await prisma.company.findMany({
    where: { name: "SuffixFix Technologies Private Limited" },
    select: { id: true, slug: true, _count: { select: { opportunities: true, boards: true } } },
  });
  check(
    "an employer with a legal suffix gets exactly one company row",
    suffixCompanies.length === 1,
    suffixCompanies.map((c) => c.slug).join(", ") || "none",
  );
  check(
    "and its board and its listings hang off that same row",
    suffixCompanies[0]?._count.boards === 1 &&
      suffixCompanies[0]?._count.opportunities === 1,
    JSON.stringify(suffixCompanies[0]?._count),
  );

  await prisma.sourceBoard.deleteMany({ where: { id: suffixBoard.id } });

  const refs = await prisma.opportunitySource.count({
    where: { sourceId: "greenhouse", externalId: { in: ["9001", "9002"] } },
  });
  check("source references persisted", refs === 2, String(refs));

  const rawStored = await prisma.opportunitySource.findFirst({
    where: { externalId: "9001" },
    select: { rawPayload: true, externalUrl: true },
  });
  check("raw payload stored verbatim", rawStored?.rawPayload !== null);
  check(
    "original application URL preserved",
    rawStored?.externalUrl === "https://job-boards.greenhouse.io/inttest/jobs/9001",
    rawStored?.externalUrl,
  );

  const syncRun = await prisma.syncRun.findFirst({
    where: { sourceId: "greenhouse" },
    orderBy: { startedAt: "desc" },
  });
  check("sync run recorded in the database", syncRun?.status === "SUCCESS");

  /* ====================================================================== */
  section("Catalog reads those records");

  const page = await catalog.search({ companySlug: "integration-test-org" });
  check("catalog returns the ingested jobs", page.total === 2, String(page.total));

  const intern = page.items.find((j) => j.title.includes("Intern"));
  check("catalog exposes the description", (intern?.descriptionText ?? "").includes("Requirements"));
  check(
    "catalog exposes the original application link",
    intern?.applicationUrl.startsWith("https://job-boards.greenhouse.io/") === true,
    intern?.applicationUrl,
  );
  check(
    "a job with no extraction yet reports NOT_EXTRACTED, not an error",
    intern?.intelligenceStatus === "NOT_EXTRACTED",
    intern?.intelligenceStatus,
  );
  check("catalog preserves source references", (intern?.sources.length ?? 0) === 1);

  /* ====================================================================== */
  section("Duplicate ingestion does not duplicate jobs");

  const sync2 = await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest"],
    fetchImpl: feedV1,
  });

  check("re-ingesting creates nothing new", sync2.itemsCreated === 0, String(sync2.itemsCreated));
  check("re-ingesting reports unchanged", sync2.itemsUnchanged === 2, String(sync2.itemsUnchanged));

  const afterRerun = await prisma.opportunity.count({
    where: { company: { slug: "integration-test-org" } },
  });
  check("row count unchanged in the database", afterRerun === 2, String(afterRerun));

  const refsAfter = await prisma.opportunitySource.count({
    where: { sourceId: "greenhouse", externalId: { in: ["9001", "9002"] } },
  });
  check("source references not duplicated", refsAfter === 2, String(refsAfter));

  /* ====================================================================== */
  section("Extraction jobs are queued automatically");

  const queue = new Queue("intelligence-test", { connection: redis, prefix: "jbfinder-test" });

  /**
   * Obliterate rather than drain.
   *
   * `drain` clears waiting and delayed jobs but leaves *active* ones. A
   * previous run that was killed mid-job leaves exactly that: an active
   * job whose lock nobody will renew. The next run's worker then inherits
   * it, counts it as stalled past the limit, and fails with
   * "job stalled more than allowable limit" — a failure inherited from
   * the last run rather than caused by this one.
   */
  await queue.obliterate({ force: true }).catch(() => undefined);

  const needing = await catalog.findNeedingExtraction(EXTRACTION_VERSION, 100);
  check("catalog identifies jobs awaiting extraction", needing.length >= 2, String(needing.length));

  /**
   * Enqueue this suite's own listings, not whatever the catalog returned.
   *
   * What this section tests is that a real worker drains a real queue
   * against real Postgres. It is not a throughput benchmark, and it is
   * not a test of other people's data. Handing it every outstanding
   * listing made the runtime a function of the current backlog — one DB
   * round trip per listing against a remote pooler — so the suite began
   * timing out at 30s once the backlog grew, reporting a worker failure
   * for what was only a large batch.
   *
   * Selecting by this suite's external ids makes the batch both small and
   * deterministic: the listings the later assertions are about are the
   * listings the worker is given.
   */
  const ownRows = await prisma.opportunity.findMany({
    where: { sources: { some: { externalId: { in: TEST_EXTERNAL_IDS } } } },
    select: { id: true },
  });
  const batch = ownRows.map((r) => r.id);

  check(
    "this suite's own listings are the ones queued",
    batch.length >= 2,
    `${batch.length} listings`,
  );

  await queue.add("extract", { opportunityIds: batch });
  const waiting = await queue.getWaitingCount();
  check("job enqueued to real Redis", waiting === 1, String(waiting));

  /* ---- a real worker drains it ---- */
  let workerProcessed = 0;
  const worker = new Worker(
    "intelligence-test",
    async (job: { data: { opportunityIds: string[] } }) => {
      const inputs = [];
      for (const id of job.data.opportunityIds) {
        const cj = await catalog.getById(id);
        if (cj) inputs.push(catalogJobToExtractionInput(cj));
      }
      const result = await processBatch(inputs, {
        store: intelligenceStore,
        rulesOnly: true,
      });
      workerProcessed = result.extracted;
      return result;
    },
    { connection: redis, concurrency: 1, prefix: "jbfinder-test" },
  );

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("worker did not finish within 30s")),
      30_000,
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

  check("a real BullMQ worker processed the queue", workerProcessed >= 2, String(workerProcessed));
  await worker.close();

  /* ====================================================================== */
  section("Extracted fields are persisted");

  const freshPage = await catalog.search({ companySlug: "integration-test-org" });
  const internJob = freshPage.items.find((j) => j.title.includes("Intern"));

  if (!internJob) {
    throw new Error(
      "The intern job is not in the catalog; earlier ingestion checks must pass first.",
    );
  }

  const intel = await intelligenceStore.get(internJob.id);

  check("intelligence row exists in PostgreSQL", intel !== null);
  check(
    "graduation batch extracted and persisted",
    JSON.stringify(intel?.eligibility.gradBatches.value) === JSON.stringify([2027]),
    JSON.stringify(intel?.eligibility.gradBatches.value),
  );
  check(
    "CGPA extracted and persisted",
    intel?.eligibility.minCgpa.value === 7.5,
    String(intel?.eligibility.minCgpa.value),
  );
  check(
    "evidence snippet survives the database round trip",
    (intel?.eligibility.gradBatches.snippet ?? "").includes("2027"),
    intel?.eligibility.gradBatches.snippet ?? "(none)",
  );
  check(
    "required skills persisted with their bucket",
    (intel?.requiredSkills ?? []).some((s) => s.skillId === "kubernetes"),
    (intel?.requiredSkills ?? []).map((s) => s.name).join(", "),
  );
  check(
    "preferred skills stay separate from required",
    (intel?.preferredSkills ?? []).some((s) => s.skillId === "postgresql") &&
      !(intel?.requiredSkills ?? []).some((s) => s.skillId === "postgresql"),
  );
  check(
    "compensation normalised and persisted",
    intel?.compensation.monthlyInrMin === 55000,
    String(intel?.compensation.monthlyInrMin),
  );

  const fieldRows = await prisma.extractedField.count({
    where: { jobIntelligence: { opportunityId: internJob.id } },
  });
  check("evidence rows written to ExtractedField", fieldRows >= 10, String(fieldRows));

  const skillRows = await prisma.jobSkill.count({
    where: { jobIntelligence: { opportunityId: internJob.id } },
  });
  check("skill rows written to JobSkill", skillRows > 0, String(skillRows));

  /* ---- the catalog now joins them ---- */
  const joined = await catalog.getById(internJob.id);
  check(
    "catalog returns the job with its intelligence attached",
    joined?.intelligence !== null && joined?.intelligenceStatus === "COMPLETE",
    joined?.intelligenceStatus,
  );

  /* ====================================================================== */
  section("Reprocessing and content-hash gating");

  const before = await intelligenceStore.get(internJob.id);

  const unchanged = await processBatch(
    [catalogJobToExtractionInput(joined!)],
    { store: intelligenceStore, rulesOnly: true },
  );
  check(
    "unchanged description is skipped, not re-extracted",
    unchanged.skipped === 1 && unchanged.extracted === 0,
    `skipped=${unchanged.skipped} extracted=${unchanged.extracted}`,
  );

  /* ---- now change the description at the source ---- */
  const feedV2 = greenhouseFeed([
    { id: 9001, title: "Platform Engineering Intern", location: "Bengaluru", content: DESCRIPTION_V2 },
    { id: 9002, title: "Backend Engineer", location: "Remote", content: "We need a Go developer." },
  ]);

  const sync3 = await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest"],
    fetchImpl: feedV2,
  });

  check("a changed description is an update, not a new job", sync3.itemsUpdated === 1 && sync3.itemsCreated === 0, `updated=${sync3.itemsUpdated} created=${sync3.itemsCreated}`);

  const stillTwo = await prisma.opportunity.count({
    where: { company: { slug: "integration-test-org" } },
  });
  check("no duplicate row created by the update", stillTwo === 2, String(stillTwo));

  const updatedJob = await catalog.getById(internJob.id);
  check(
    "catalog shows the new description",
    (updatedJob?.descriptionText ?? "").includes("8.5"),
  );

  const reextracted = await processBatch(
    [catalogJobToExtractionInput(updatedJob!)],
    { store: intelligenceStore, rulesOnly: true },
  );
  check(
    "a changed description triggers re-extraction",
    reextracted.extracted === 1,
    `extracted=${reextracted.extracted} skipped=${reextracted.skipped}`,
  );

  const after = await intelligenceStore.get(internJob.id);
  check(
    "re-extraction persisted the new values",
    after?.eligibility.minCgpa.value === 8.5 &&
      JSON.stringify(after?.eligibility.gradBatches.value) === JSON.stringify([2028]),
    `cgpa=${after?.eligibility.minCgpa.value} batch=${JSON.stringify(after?.eligibility.gradBatches.value)}`,
  );
  check(
    "the description hash changed",
    before?.descriptionHash !== after?.descriptionHash,
  );

  /* ---- version bump forces reprocessing ---- */
  await prisma.jobIntelligence.update({
    where: { opportunityId: internJob.id },
    data: { extractionVersion: EXTRACTION_VERSION - 1 },
  });

  /**
   * The limit has to clear the real backlog, not a round number.
   *
   * This asked whether the test's listing was in the first 100 rows of a
   * catalog-wide query. That holds on a near-empty database and stops
   * holding the moment there is a backlog — with 5,700 listings awaiting
   * extraction, the one row this assertion is about is truncated away and
   * the failure reads as "version bumps are not detected", which is not
   * what happened.
   */
  const stale = await catalog.findNeedingExtraction(EXTRACTION_VERSION, 50_000);
  check(
    "a stale extraction version is picked up for reprocessing",
    stale.includes(internJob.id),
    `${stale.length} listings awaiting extraction`,
  );

  /* ====================================================================== */
  section("Failure handling");

  /* ---- failed extraction must not delete the job ---- */
  const beforeFailure = await prisma.opportunity.count({
    where: { company: { slug: "integration-test-org" } },
  });

  const broken = await processBatch(
    [
      {
        opportunityId: internJob.id,
        title: "x",
        descriptionText: "y",
        // An invalid URL makes validation fail downstream.
        applicationUrl: "",
      },
    ],
    { store: intelligenceStore, rulesOnly: true, force: true },
  );

  const afterFailure = await prisma.opportunity.count({
    where: { company: { slug: "integration-test-org" } },
  });

  check(
    "a problematic extraction does not delete the job",
    afterFailure === beforeFailure,
    `${beforeFailure} -> ${afterFailure}`,
  );
  check(
    "the job is still readable from the catalog",
    (await catalog.getById(internJob.id)) !== null,
  );
  check(
    "the problem is recorded rather than silently dropped",
    broken.results[0].status === "NEEDS_REVIEW" || broken.failed === 1,
    `status=${broken.results[0]?.status}`,
  );

  /* ---- a failed board sync must not close the catalog ---- */
  const allFail = (async () => new Response("down", { status: 500 })) as typeof fetch;

  const outage = await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest"],
    fetchImpl: allFail,
  });

  check("a total outage fails the sync", outage.status === "FAILED");
  check("the outage closed nothing", outage.itemsClosed === 0);

  const liveAfterOutage = await prisma.opportunity.count({
    where: {
      company: { slug: "integration-test-org" },
      lifecycle: { notIn: ["CLOSED", "EXPIRED"] },
    },
  });
  check(
    "jobs survive a total source outage",
    liveAfterOutage === 2,
    String(liveAfterOutage),
  );

  /* ---- a genuinely removed job does close ---- */

  /*
   * Closing requires a complete picture of the source: a partial board sync
   * deliberately refuses to close, since it cannot know what the boards it
   * skipped still list. Other greenhouse boards (e.g. one left by verify:e2e)
   * are therefore disabled for this section and restored afterwards.
   */
  const otherBoards = (await ingestionStore.listBoards("greenhouse")).filter(
    (b) => b.enabled && b.boardIdentifier !== "inttest",
  );

  for (const board of otherBoards) {
    await ingestionStore.updateBoard(board.id, { enabled: false });
  }

  check(
    "isolated the source for the close test",
    true,
    `${otherBoards.length} other board(s) temporarily disabled`,
  );

  const feedShrunk = greenhouseFeed([
    { id: 9001, title: "Platform Engineering Intern", location: "Bengaluru", content: DESCRIPTION_V2 },
  ]);

  const sync4 = await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest"],
    fetchImpl: feedShrunk,
  });

  /*
   * Scoped to this suite's company. The run may also close listings from
   * boards disabled just above — which is correct: a disabled board's jobs
   * should close on the next full sync of its source.
   */
  const closed = await prisma.opportunity.count({
    where: { company: { slug: "integration-test-org" }, lifecycle: "CLOSED" },
  });

  check(
    "a genuinely vanished job is closed",
    sync4.itemsClosed >= 1,
    `${sync4.itemsClosed} closed across the source`,
  );
  check("exactly this suite's vanished job closed", closed === 1, String(closed));

  const stillPresent = await prisma.opportunity.count({
    where: { company: { slug: "integration-test-org" } },
  });
  check(
    "a closed job is marked, never deleted",
    stillPresent === 2,
    String(stillPresent),
  );

  check(
    "closed jobs are hidden from the default catalog view",
    (await catalog.search({ companySlug: "integration-test-org" })).total === 1,
  );

  /* ---- and reopens ---- */
  const sync5 = await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest"],
    fetchImpl: feedV2,
  });
  check("a returning job reopens", sync5.itemsReopened === 1, String(sync5.itemsReopened));

  /* ---- a partial board sync must refuse to close ---- */
  // Regression for the bug that syncing one board closed every other board's
  // listings under the same source.
  const siblingBoard = await ingestionStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "inttest-sibling",
    companyName: "Integration Test Org",
    enabled: true,
  });

  const partial = await runSync({
    sourceId: "greenhouse",
    store: ingestionStore,
    boardIdentifiers: ["inttest"],
    fetchImpl: greenhouseFeed([]),
  });

  check(
    "a partial board sync closes nothing",
    partial.itemsClosed === 0,
    String(partial.itemsClosed),
  );
  check(
    "and explains why it skipped close-missing",
    partial.warnings.some((w) =>
      w.toLowerCase().includes("skipped close-missing"),
    ),
    partial.warnings.join(" | "),
  );

  const survivors = await prisma.opportunity.count({
    where: {
      company: { slug: "integration-test-org" },
      lifecycle: { notIn: ["CLOSED", "EXPIRED"] },
    },
  });
  check(
    "sibling-board listings survive a partial sync",
    survivors > 0,
    String(survivors),
  );

  await ingestionStore.updateBoard(siblingBoard.id, { enabled: false });

  // Restore whatever we disabled, so the suite leaves no side effects.
  for (const board of otherBoards) {
    await ingestionStore.updateBoard(board.id, { enabled: true });
  }

  /* ====================================================================== */
  section("Transaction safety and relationships");

  const orphanFields = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*) as count FROM "ExtractedField" ef
    LEFT JOIN "JobIntelligence" ji ON ef."jobIntelligenceId" = ji.id
    WHERE ji.id IS NULL`;
  check("no orphaned evidence rows", Number(orphanFields[0].count) === 0);

  const orphanSources = await prisma.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*) as count FROM "OpportunitySource" os
    LEFT JOIN "Opportunity" o ON os."opportunityId" = o.id
    WHERE o.id IS NULL`;
  check("no orphaned source references", Number(orphanSources[0].count) === 0);

  const fkEnforced = await prisma.jobIntelligence
    .create({
      data: {
        opportunityId: "does-not-exist",
        extractionVersion: 1,
        applicationUrl: "https://x.test",
      },
    })
    .then(() => false)
    .catch(() => true);
  check("foreign keys are enforced by the database", fkEnforced);

  /* ---- cascade delete keeps the graph consistent ---- */
  const temp = await prisma.opportunity.findFirst({
    where: { company: { slug: "integration-test-org" }, title: { contains: "Backend" } },
    select: { id: true },
  });

  if (temp) {
    await prisma.opportunity.delete({ where: { id: temp.id } });
    const leftover = await prisma.opportunitySource.count({
      where: { opportunityId: temp.id },
    });
    check("deleting a job cascades to its source references", leftover === 0);
  }

  /* ====================================================================== */
  section("Multi-location preservation");

  await ingestionStore.addBoard({
    sourceId: "workable",
    boardIdentifier: "inttest-multi",
    companyName: "Integration Test Org",
    enabled: true,
  });

  const workableFeed = (async (input: RequestInfo | URL) => {
    if (!String(input).includes("workable.com")) {
      return new Response("not found", { status: 404 });
    }
    return new Response(
      JSON.stringify({
        name: "Integration Test Org",
        jobs: [
          {
            title: "Lead Data Engineer",
            shortcode: "MULTI1",
            url: "https://apply.workable.com/j/MULTI1",
            city: "Milan",
            country: "Italy",
            description: "<p>Data work.</p>",
            employment_type: "Full-time",
          },
          {
            title: "Lead Data Engineer",
            shortcode: "MULTI1",
            url: "https://apply.workable.com/j/MULTI1",
            city: "Cagliari",
            country: "Italy",
            description: "<p>Data work.</p>",
            employment_type: "Full-time",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const multiSync = await runSync({
    sourceId: "workable",
    store: ingestionStore,
    boardIdentifiers: ["inttest-multi"],
    fetchImpl: workableFeed,
  });

  check("multi-location role ingests as one job", multiSync.itemsCreated === 1, String(multiSync.itemsCreated));

  /*
   * Scoped to the row this test just created, not to its title. The
   * catalogue holds five listings called "Lead Data Engineer" from real
   * boards, so matching on title alone returned whichever one Postgres
   * happened to hand back — the assertion passed or failed on row order
   * rather than on behaviour.
   */
  const multiJob = await prisma.opportunity.findFirst({
    where: {
      title: "Lead Data Engineer",
      sources: {
        some: {
          sourceId: "workable",
          externalUrl: "https://apply.workable.com/j/MULTI1",
        },
      },
    },
    select: { location: true },
  });
  check(
    "both locations preserved on the persisted row",
    (multiJob?.location ?? "").includes("Milan") &&
      (multiJob?.location ?? "").includes("Cagliari"),
    multiJob?.location ?? "(none)",
  );

  /* ====================================================================== */
  section("Extraction history");

  const history = await prisma.extractionHistory.count();
  check(
    "extraction history is being written",
    history > 0,
    `${history} rows`,
  );

  const versions = await prisma.extractionHistory.findMany({
    where: { opportunityId: internJob.id },
    orderBy: { createdAt: "asc" },
    select: { trigger: true, outcome: true, overallConfidence: true },
  });
  check(
    "history records more than one attempt for a re-extracted job",
    versions.length >= 2,
    `${versions.length} attempts: ${versions.map((v) => v.trigger).join(", ")}`,
  );

  /* ====================================================================== */
  section("Description preservation");

  /**
   * A re-sync that carries no description must not erase the one we have.
   *
   * Detail fetches are capped per run, so a listing past the cap comes back
   * from the list endpoint with `descriptionText: null`. That used to be
   * written straight through, and the catalog silently lost descriptions it
   * had already fetched — found when extraction kept re-selecting listings
   * whose stored hash was of real text while the column had gone empty.
   *
   * Only meaningful against Prisma: the in-memory store does not persist
   * descriptions at all, so this cannot be checked with a test double.
   */
  {
    const base = {
      slug: "desc-keep-engineer-remote",
      title: "Description Preservation Engineer",
      companyName: "Inttest Desc Co",
      companySlug: TEST_COMPANY_SLUGS[0],
      companyMark: "ID",
      type: "FULL_TIME" as const,
      roleCategory: "ENGINEERING" as const,
      location: "Remote",
      city: null,
      country: null,
      mode: "REMOTE" as const,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      salaryRaw: null,
      skills: [],
      deadline: null,
      postedAt: null,
      experienceLevel: "MID" as const,
      gradBatches: [],
      degrees: [],
      branches: [],
      applicationUrl: "https://example.com/jobs/9001",
      externalId: TEST_EXTERNAL_IDS[0],
      externalUrl: "https://example.com/jobs/9001",
    };

    const withText = await ingestionStore.upsertJob({
      job: {
        ...base,
        descriptionHtml: "<p>The original description.</p>",
        descriptionText: "The original description.",
        contentHash: "hash-with-description",
      },
      sourceId: "greenhouse",
      now: new Date().toISOString(),
    });

    // The same listing again, changed enough to trigger a content update,
    // but with no description — exactly what a list-only fetch produces.
    await ingestionStore.upsertJob({
      job: {
        ...base,
        title: "Description Preservation Engineer II",
        descriptionHtml: null,
        descriptionText: null,
        contentHash: "hash-without-description",
      },
      sourceId: "greenhouse",
      mergeInto: withText.opportunityId,
      now: new Date().toISOString(),
    });

    const after = await prisma.opportunity.findUnique({
      where: { id: withText.opportunityId },
      select: { title: true, descriptionText: true, descriptionHtml: true },
    });

    check(
      "a re-sync with no description keeps the description already fetched",
      after?.descriptionText === "The original description.",
      `got ${JSON.stringify(after?.descriptionText)}`,
    );
    check(
      "the same is true of the HTML description",
      after?.descriptionHtml === "<p>The original description.</p>",
      `got ${JSON.stringify(after?.descriptionHtml)}`,
    );
    // The rest of the update must still apply — this protects the
    // description, it does not freeze the row.
    check(
      "other fields in that same re-sync are still updated",
      after?.title === "Description Preservation Engineer II",
      `got ${JSON.stringify(after?.title)}`,
    );
  }

  /* ====================================================================== */
  await cleanup();
  await queue.obliterate({ force: true }).catch(() => undefined);
  await queue.close();
}

main()
  .then(async () => {
    await prisma.$disconnect();
    await redis.quit();
    console.log(
      failures === 0
        ? `\nAll ${checks} integration checks passed against real PostgreSQL + Redis.\n`
        : `\n${failures} of ${checks} integration checks FAILED.\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch(async (error) => {
    await prisma.$disconnect().catch(() => undefined);
    await redis.quit().catch(() => undefined);
    console.error("\nIntegration suite crashed:", error);
    process.exit(1);
  });
