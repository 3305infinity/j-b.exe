/**
 * Controlled live pilot for one or more registered sources.
 *
 *     npm run feed-pilot -- --dry-run
 *     npm run feed-pilot -- --sources simplifyinternships,speedyapply
 *     npm run feed-pilot -- --enable --sources simplifyinternships
 *
 * Generic where `github-pilot` is Simplify-specific: it drives whatever
 * source ids it is given through the registry, the real connector, the
 * real HTTP client and the real pipeline, and reports the metric table
 * the feed-expansion brief asks for.
 *
 * Defaults to the six GitHub-hosted list sources, because those are what
 * this gate added or changed.
 *
 * ## What `--enable` does, and why it is a flag
 *
 * `seedRegistry` writes `enabled` only when it creates a Source row —
 * "operator choices like `enabled` and sync cadence are left alone" — so
 * flipping `enabledByDefault` in the catalogue does nothing to a source
 * that already exists in the database. That is correct: an operator who
 * turned a source off should not have it turned back on by a deploy.
 *
 * It also means enabling an existing source is a deliberate act, and
 * this is where that act lives. Without `--enable` the script reports
 * the mismatch and changes nothing.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { SOURCE_META } from "../src/lib/sources/catalog";
import { resolveCountry } from "../src/server/ingestion/country";
import { createHttpClient } from "../src/server/ingestion/http";
import { classifyIndiaRelevance } from "../src/server/ingestion/india-relevance";
import { runSync } from "../src/server/ingestion/pipeline";
import { getConnector } from "../src/server/ingestion/registry";
import { PrismaIngestionStore } from "../src/server/ingestion/store/prisma-store";
import type { RawJob } from "../src/server/ingestion/types";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const doEnable = argv.includes("--enable");

function flag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** The boards these single-list sources serve. One each, by construction. */
const BOARDS: Record<string, string> = {
  simplifyinternships: "summer2027",
  simplifynewgrad: "newgrad",
  speedyapply: "intl",
  lampzi: "india",
  fresherflow: "india",
  dreamwork: "india",
};

const SOURCES = (flag("sources") ?? Object.keys(BOARDS).join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const limitOverride = flag("limit") ? Number(flag("limit")) : undefined;

interface Row {
  sourceId: string;
  fetched: number;
  valid: number;
  outOfScope: number;
  closedByList: number;
  malformed: number;
  repeated: number;
  created: number;
  existing: number;
  merged: number;
  closed: number;
  india: number;
  remoteIndia: number;
  indiaEligible: number;
  unknownPlace: number;
  internships: number;
  fresherJobs: number;
  hackathons: number;
  fetchFailures: number;
  notes: string[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Bucket one listing by what it states, for the report only.
 *
 * Deliberately crude and deliberately not authoritative: the pipeline
 * does the real classification on its way into the database. This is a
 * second opinion computed from the connector's own output, so the report
 * describes what the feed carried rather than what survived.
 */
function tally(job: RawJob, row: Row) {
  /*
   * A country the record itself stated beats one guessed from the
   * location text. Without this the report under-counted Dreamwork by
   * ten — its locations read like "IN KA Prestige Tech Park", which
   * resolves to nothing, while the record's own `countryCode` says IN.
   */
  const stated = (job.raw as { countryCode?: unknown } | undefined)?.countryCode;

  const verdict = classifyIndiaRelevance({
    location: job.location ?? null,
    country:
      typeof stated === "string" && stated
        ? stated
        : job.location
          ? resolveCountry(job.location)
          : null,
    title: job.title,
    description: job.descriptionText ?? null,
  });

  if (verdict.relevance === "india") row.india++;
  else if (verdict.relevance === "remote-india") row.remoteIndia++;
  else if (verdict.relevance === "global-india-eligible") row.indiaEligible++;
  else if (verdict.relevance === "unknown") row.unknownPlace++;

  const type = `${job.employmentType ?? ""} ${job.title}`.toLowerCase();
  if (/\bintern(ship)?\b/.test(type)) row.internships++;
  else if (/\b(hackathon|datathon|codefest)\b/.test(type)) row.hackathons++;
  else row.fresherJobs++;
}

async function pilot(sourceId: string): Promise<Row> {
  const row: Row = {
    sourceId,
    fetched: 0,
    valid: 0,
    outOfScope: 0,
    closedByList: 0,
    malformed: 0,
    repeated: 0,
    created: 0,
    existing: 0,
    merged: 0,
    closed: 0,
    india: 0,
    remoteIndia: 0,
    indiaEligible: 0,
    unknownPlace: 0,
    internships: 0,
    fresherJobs: 0,
    hackathons: 0,
    fetchFailures: 0,
    notes: [],
  };

  const meta = SOURCE_META[sourceId];
  const connector = getConnector(sourceId);
  const board = BOARDS[sourceId];

  if (!meta || !connector || !board) {
    row.notes.push("not a known single-list source");
    return row;
  }

  console.log(`\n${"-".repeat(74)}\n${sourceId} — ${meta.label}`);

  const store = new PrismaIngestionStore(prisma);
  const limit = limitOverride ?? meta.defaultMaxItemsPerRun ?? 1000;

  /* ------------------- read it once, purely to count ------------------- */

  const http = createHttpClient({
    minIntervalMs: meta.minRequestIntervalMs,
    timeoutMs: 60_000,
  });

  try {
    const result = await connector.fetchJobs({
      board: { boardIdentifier: board },
      http,
      logger: {
        debug() {},
        info() {},
        warn: (m) => row.notes.push(m),
        error: (m) => row.notes.push(m),
      },
      limit: Number.MAX_SAFE_INTEGER,
    });

    row.valid = result.jobs.length;
    row.fetched = result.jobs.length;
    for (const job of result.jobs) tally(job, row);

    /*
     * The connectors state their own counts in warnings, so the report
     * reads them back rather than recomputing. Each pattern is matched
     * on its own phrasing: an earlier version matched any leading
     * number, which picked up the "N record(s) read" preamble and
     * reported every record a source read as a record it rejected.
     */
    for (const warning of result.warnings) {
      row.notes.push(warning);
      const take = (re: RegExp): number => {
        const m = re.exec(warning);
        return m ? Number(m[1]) : 0;
      };
      row.outOfScope += take(/(\d+) did not state an Indian location/);
      row.closedByList += take(/(\d+) record\(s\) the list marks as closed/);
      row.closedByList += take(/(\d+) record\(s\) skipped: marked inactive/);
      row.malformed += take(/(\d+) (?:record|row)\(s\) lacked/);
      row.repeated += take(/(\d+) (?:record|row)\(s\) repeated/);
    }
    console.log(`  connector returned ${row.valid} listing(s)`);
  } catch (error) {
    row.fetchFailures++;
    row.notes.push(`fetch failed: ${describe(error)}`);
    console.log(`  FETCH FAILED: ${describe(error)}`);
    return row;
  }

  if (dryRun) {
    console.log("  dry run — nothing written");
    return row;
  }

  /* --------------------------- then ingest ---------------------------- */

  const boards = await store.listBoards(sourceId);
  if (!boards.some((b) => b.boardIdentifier === board)) {
    await store.addBoard({
      sourceId,
      boardIdentifier: board,
      companyName: undefined,
      enabled: true,
      lastError: null,
      lastSuccessfulSyncAt: null,
    });
    console.log(`  registered board "${board}"`);
  }

  const sync = await runSync({
    sourceId,
    store,
    boardIdentifiers: [board],
    limitPerBoard: limit,
    onLog: (level, message) => {
      if (level === "error" || level === "warn") console.log(`    [${level}] ${message}`);
    },
  });

  row.created = sync.itemsCreated;
  row.existing = sync.itemsUpdated;
  row.merged = sync.duplicatesMerged;
  row.closed = sync.itemsClosed;
  if (sync.error) {
    row.fetchFailures++;
    row.notes.push(sync.error);
  }

  console.log(
    `  → ${sync.status}: ${sync.itemsFetched} fetched, ${sync.itemsCreated} created, ` +
      `${sync.itemsUpdated} updated, ${sync.duplicatesMerged} merged, ${sync.itemsClosed} closed`,
  );

  return row;
}

async function reconcileEnabled() {
  console.log("=".repeat(74));
  console.log("SOURCE ENABLED STATE");
  console.log("=".repeat(74));

  for (const id of SOURCES) {
    const meta = SOURCE_META[id];
    if (!meta) continue;
    const dbRow = await prisma.source.findUnique({ where: { id } });

    if (!dbRow) {
      console.log(`  ${id}: no row yet — seedRegistry will create it as enabled=${meta.enabledByDefault}`);
      continue;
    }

    if (dbRow.enabled === meta.enabledByDefault) {
      console.log(`  ${id}: enabled=${dbRow.enabled} (matches the catalogue)`);
      continue;
    }

    if (!doEnable) {
      console.log(
        `  ${id}: database says enabled=${dbRow.enabled}, catalogue says ${meta.enabledByDefault}. ` +
          "Re-run with --enable to apply. Nothing changed.",
      );
      continue;
    }

    await prisma.source.update({
      where: { id },
      data: { enabled: meta.enabledByDefault },
    });
    console.log(`  ${id}: enabled ${dbRow.enabled} → ${meta.enabledByDefault}`);
  }
}

function table(rows: Row[]) {
  const columns: [string, (r: Row) => number | string][] = [
    ["records read", (r) => r.fetched + r.outOfScope + r.closedByList + r.malformed + r.repeated],
    ["valid, in scope", (r) => r.valid],
    ["excluded: closed by list", (r) => r.closedByList],
    ["excluded: not India", (r) => r.outOfScope],
    ["excluded: malformed", (r) => r.malformed],
    ["excluded: repeated row", (r) => r.repeated],
    ["new unique opportunities", (r) => r.created],
    ["existing matches", (r) => r.existing],
    ["duplicates merged", (r) => r.merged],
    ["closed this run", (r) => r.closed],
    ["India-located", (r) => r.india],
    ["remote, explicitly India", (r) => r.remoteIndia],
    ["India-eligible elsewhere", (r) => r.indiaEligible],
    ["unknown location", (r) => r.unknownPlace],
    ["internships", (r) => r.internships],
    ["fresher / other jobs", (r) => r.fresherJobs],
    ["hackathons", (r) => r.hackathons],
    ["fetch failures", (r) => r.fetchFailures],
  ];

  const width = 26;
  console.log(`\n${"=".repeat(74)}\nPILOT METRICS\n${"=".repeat(74)}`);
  console.log(
    "metric".padEnd(width) + rows.map((r) => r.sourceId.slice(0, 13).padStart(15)).join(""),
  );
  for (const [label, get] of columns) {
    console.log(
      label.padEnd(width) + rows.map((r) => String(get(r)).padStart(15)).join(""),
    );
  }

  console.log("\nNotes:");
  for (const r of rows) {
    if (r.notes.length === 0) continue;
    console.log(`  ${r.sourceId}:`);
    for (const n of r.notes.slice(0, 8)) console.log(`    - ${n}`);
  }
  console.log(
    "\nUnknown location is reported as unknown and never counted as India.",
  );
}

async function main() {
  console.log(
    `Feed pilot — ${SOURCES.length} source(s)\n` +
      `mode: ${dryRun ? "dry run (nothing written)" : "live ingestion"}` +
      `${doEnable ? ", --enable set" : ""}\n`,
  );

  const store = new PrismaIngestionStore(prisma);
  if (!dryRun) {
    await store.seedRegistry();
    await reconcileEnabled();
  }

  const rows: Row[] = [];
  for (const sourceId of SOURCES) rows.push(await pilot(sourceId));

  table(rows);
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
