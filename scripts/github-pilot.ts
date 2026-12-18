/**
 * Controlled live ingestion pilot for the GitHub-hosted opportunity lists.
 *
 *     npm run github-pilot -- --limit 150
 *     npm run github-pilot -- --limit 150 --source simplifyinternships
 *     npm run github-pilot -- --dry-run
 *
 * Reads the real files over the real HTTP client and runs them through the
 * real pipeline — the same normalise, dedupe, lifecycle and persistence
 * path every other source uses. Nothing here reimplements ingestion.
 *
 * `--dry-run` fetches and parses but writes nothing, which is the honest
 * way to see what a feed holds before deciding to take it.
 *
 * The per-run cap is the point of calling this a pilot: the two lists
 * carry roughly 8,200 open listings between them, and reading all of them
 * is a decision for whoever owns the catalogue, not a side effect of
 * running a verification script.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { resolveCountry } from "../src/server/ingestion/country";
import {
  parseFeed,
  SIMPLIFY_FEEDS,
  simplifyRawUrl,
} from "../src/server/ingestion/connectors/github-jobs";
import { createHttpClient } from "../src/server/ingestion/http";
import { runSync } from "../src/server/ingestion/pipeline";
import { PrismaIngestionStore } from "../src/server/ingestion/store/prisma-store";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");

function flag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

const limit = Number(flag("limit") ?? 150);
const only = flag("source");

const SOURCES = Object.keys(SIMPLIFY_FEEDS).filter((id) => !only || id === only);

interface Report {
  sourceId: string;
  repo: string;
  fetched: number;
  valid: number;
  rejected: Map<string, number>;
  created: number;
  updated: number;
  merged: number;
  closed: number;
  india: number;
  unknownLocation: number;
  retries: number;
  failures: string[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main() {
  console.log(
    `GitHub list ingestion pilot — ${SOURCES.length} source(s), cap ${limit}/board\n` +
      `mode: ${dryRun ? "dry run (nothing is written)" : "live ingestion"}\n`,
  );

  const store = new PrismaIngestionStore(prisma);
  if (!dryRun) await store.seedRegistry();

  const reports: Report[] = [];

  for (const sourceId of SOURCES) {
    const feed = SIMPLIFY_FEEDS[sourceId]!;
    const report: Report = {
      sourceId,
      repo: feed.repo,
      fetched: 0,
      valid: 0,
      rejected: new Map(),
      created: 0,
      updated: 0,
      merged: 0,
      closed: 0,
      india: 0,
      unknownLocation: 0,
      retries: 0,
      failures: [],
    };
    reports.push(report);

    console.log(`\n${feed.repo}`);
    console.log(`  ${simplifyRawUrl(feed)}`);

    /* ----------------------- fetch and inspect ----------------------- */

    const http = createHttpClient({
      minIntervalMs: 2000,
      onRetry: ({ attempt, reason }) => {
        report.retries++;
        console.log(`  retry ${attempt + 1}: ${reason}`);
      },
    });

    let raw: unknown;
    try {
      raw = await http.getJson<unknown>(simplifyRawUrl(feed));
    } catch (error) {
      report.failures.push(`fetch failed: ${describe(error)}`);
      console.log(`  fetch failed: ${describe(error)}`);
      continue;
    }

    report.fetched = Array.isArray(raw) ? raw.length : 0;
    console.log(`  records in file: ${report.fetched}`);

    /*
     * Parsed with no cap first, purely to count. This is the same code
     * path the connector uses, so the valid/rejected split reported here
     * is the one ingestion will act on.
     */
    try {
      const all = parseFeed(raw, feed, Number.MAX_SAFE_INTEGER);
      report.valid = all.jobs.length;

      for (const warning of all.warnings) {
        const match = /^(\d+) record\(s\) skipped: (.+)\.$/.exec(warning);
        if (match) report.rejected.set(match[2]!, Number(match[1]));
      }

      for (const job of all.jobs) {
        const country = resolveCountry(job.location ?? null);
        if (country === "India") report.india++;
        if (country === null) report.unknownLocation++;
      }
    } catch (error) {
      report.failures.push(`parse failed: ${describe(error)}`);
      console.log(`  parse failed: ${describe(error)}`);
      continue;
    }

    console.log(`  open and usable: ${report.valid}`);
    for (const [reason, n] of [...report.rejected].sort((a, b) => b[1] - a[1])) {
      console.log(`    rejected ${n}: ${reason}`);
    }
    console.log(
      `  India by resolved country: ${report.india}; location unresolved: ${report.unknownLocation}`,
    );

    if (dryRun) continue;

    /* --------------------------- ingest ------------------------------ */

    const boards = await store.listBoards(sourceId);
    if (!boards.some((b) => b.boardIdentifier === feed.board)) {
      await store.addBoard({
        sourceId,
        boardIdentifier: feed.board,
        companyName: undefined,
        enabled: true,
        lastError: null,
        lastSuccessfulSyncAt: null,
      });
      console.log(`  registered board "${feed.board}"`);
    }

    const sync = await runSync({
      sourceId,
      store,
      boardIdentifiers: [feed.board],
      limitPerBoard: limit,
      onLog: (level, message) => {
        if (level === "error" || level === "warn") {
          console.log(`    [${level}] ${message}`);
        }
      },
    });

    report.created = sync.itemsCreated;
    report.updated = sync.itemsUpdated;
    report.merged = sync.duplicatesMerged;
    report.closed = sync.itemsClosed;
    if (sync.error) report.failures.push(sync.error);
    report.failures.push(...sync.warnings.slice(0, 6));

    console.log(
      `  → ${sync.status}: ${sync.itemsFetched} fetched, ${sync.itemsCreated} created, ` +
        `${sync.itemsUpdated} updated, ${sync.duplicatesMerged} merged, ${sync.itemsClosed} closed`,
    );
  }

  /* ---------------------------- summary ----------------------------- */

  console.log(`\n${"=".repeat(70)}\nPilot report\n${"=".repeat(70)}`);

  for (const r of reports) {
    const rejectedTotal = [...r.rejected.values()].reduce((a, b) => a + b, 0);
    console.log(`\n${r.repo}  [${r.sourceId}]`);
    console.log(`  1. records fetched        ${r.fetched}`);
    console.log(`  2. valid records          ${r.valid}`);
    console.log(`  3. rejected               ${rejectedTotal}`);
    for (const [reason, n] of [...r.rejected].sort((a, b) => b[1] - a[1])) {
      console.log(`       ${String(n).padStart(6)}  ${reason}`);
    }
    console.log(`  4. new unique created     ${r.created}`);
    console.log(`  5. duplicates merged      ${r.merged}  (updated: ${r.updated}, closed: ${r.closed})`);
    console.log(`  6. India-relevant         ${r.india}   (by resolved country, across all valid records)`);
    console.log(`  7. unknown location       ${r.unknownLocation}`);
    console.log(`  8. retries                ${r.retries}`);
    if (r.failures.length > 0) {
      console.log(`     failures and limits:`);
      for (const f of r.failures) console.log(`       - ${f}`);
    } else {
      console.log(`     failures and limits:   none`);
    }
  }

  await prisma.$disconnect();
}

void main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exitCode = 1;
});
