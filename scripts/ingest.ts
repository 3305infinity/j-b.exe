/**
 * Ingestion CLI.
 *
 *   npm run ingest -- --source greenhouse --board vercel
 *   npm run ingest -- --source lever --board leverdemo --limit 20
 *   npm run ingest -- --source greenhouse       # every board of one source
 *   npm run ingest -- --registered              # every board actually registered
 *   npm run ingest -- --all                     # every seeded demo board
 *   npm run ingest -- --discover <careers-url>  # detect a company's ATS
 *   npm run ingest -- --list                    # registry + health
 *
 * Writes to the in-memory store by default, which makes this safe to run
 * against live APIs without a database. Set INGESTION_STORE=prisma and
 * DATABASE_URL to persist.
 */
import "dotenv/config";

import { SOURCE_CATALOG } from "../src/lib/sources/catalog";
import { detectAts } from "../src/server/ingestion/discovery/ats-detect";
import { createHttpClient } from "../src/server/ingestion/http";
import { runExpiry, runSync } from "../src/server/ingestion/pipeline";
import { getConnector } from "../src/server/ingestion/registry";
import { createStore } from "../src/server/ingestion/store";
import type { IngestionStore } from "../src/server/ingestion/store/types";

/** What the catalog holds now. Shared by every exit path. */
async function printCatalog(store: IngestionStore) {
  const counts = await store.countOpportunities();
  console.log("\nCatalog after run:");
  console.log(`  total listings   : ${counts.total}`);
  console.log(`  by lifecycle     : ${JSON.stringify(counts.byLifecycle)}`);
  console.log(`  by source refs   : ${JSON.stringify(counts.bySource)}`);
  console.log(`  multi-source     : ${counts.multiSource}`);
  return counts;
}

interface Args {
  source?: string;
  board?: string;
  limit?: number;
  all?: boolean;
  /** Sync every enabled board of every enabled source. */
  registered?: boolean;
  list?: boolean;
  discover?: string;
  expire?: boolean;
  json?: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    switch (arg) {
      case "--source":
      case "-s":
        args.source = next();
        break;
      case "--board":
      case "-b":
        args.board = next();
        break;
      case "--limit":
      case "-n":
        args.limit = Number(next());
        break;
      case "--all":
        args.all = true;
        break;
      case "--registered":
        args.registered = true;
        break;
      case "--list":
        args.list = true;
        break;
      case "--discover":
        args.discover = next();
        break;
      case "--expire":
        args.expire = true;
        break;
      case "--json":
        args.json = true;
        break;
    }
  }
  return args;
}

/**
 * Boards used when `--all` runs without a configured registry.
 *
 * These are real, public ATS boards, included only so the engine can be
 * demonstrated end to end. They are NOT product content — nothing seeds the
 * user-facing catalog from here.
 */
const DEMO_BOARDS: { sourceId: string; board: string }[] = [
  { sourceId: "greenhouse", board: "vercel" },
  { sourceId: "lever", board: "leverdemo" },
  { sourceId: "ashby", board: "ramp" },
  { sourceId: "workable", board: "moneyfarm" },
  { sourceId: "recruitee", board: "jobtome" },
];

async function listRegistry(store: IngestionStore) {
  const sources = await store.listSources();
  const width = Math.max(...sources.map((s) => s.id.length)) + 2;

  console.log("\nSource registry\n");
  for (const group of ["ats", "platform", "discovery", "restricted"] as const) {
    const inGroup = SOURCE_CATALOG.filter((s) => s.group === group);
    if (inGroup.length === 0) continue;

    console.log(`  ${group.toUpperCase()}`);
    for (const meta of inGroup) {
      const record = sources.find((s) => s.id === meta.id);
      const boards = await store.listBoards(meta.id);
      const status =
        meta.kind === "PLACEHOLDER"
          ? "not implemented"
          : `${record?.health ?? "UNKNOWN"}, ${boards.length} board(s)`;
      console.log(
        `    ${meta.id.padEnd(width)} ${meta.kind.padEnd(18)} ${status}`,
      );
      if (meta.accessRequirement) {
        console.log(`    ${" ".repeat(width)} needs: ${meta.accessRequirement}`);
      }
    }
    console.log("");
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const store = await createStore();

  /**
   * Make sure the source registry exists before anything references it.
   *
   * `SourceBoard` has a foreign key to `Source`, so against a fresh database
   * every command here failed with an opaque constraint violation. It only
   * ever worked because the verification suites happened to seed the same
   * database first — which is not a dependency a CLI should have.
   *
   * Idempotent: it upserts catalog metadata and leaves operator choices
   * like `enabled` and sync cadence alone.
   */
  if ("seedRegistry" in store && typeof store.seedRegistry === "function") {
    await (store as { seedRegistry(): Promise<void> }).seedRegistry();
  }

  if (args.list) {
    await listRegistry(store);
    return;
  }

  if (args.discover) {
    const http = createHttpClient({ minIntervalMs: 500 });
    console.log(`\nDetecting ATS for ${args.discover}\n`);

    const detection = await detectAts(
      args.discover,
      http,
      async (sourceId, boardId) => {
        const connector = getConnector(sourceId);
        if (!connector?.probeBoard) return { ok: false };
        return connector.probeBoard(boardId, http);
      },
    );

    if (!detection) {
      console.log("  No ATS detected.");
      console.log(
        "  The page may use an ATS this detector does not cover, or render its board client-side.",
      );
      return;
    }

    console.log(`  ATS        : ${detection.sourceId}`);
    console.log(`  Board      : ${detection.boardIdentifier}`);
    console.log(`  Confidence : ${detection.confidence.toFixed(2)}`);
    console.log(`  Verified   : ${detection.verified ?? "not probed"}`);
    if (detection.jobCount !== undefined) {
      console.log(`  Jobs       : ${detection.jobCount}`);
    }
    console.log(`  Evidence   : ${detection.evidence}`);

    if (detection.verified) {
      await store.recordDiscoveredCompany({
        name: detection.boardIdentifier,
        careersUrl: args.discover,
        detectedAts: detection.sourceId,
        detectedBoardId: detection.boardIdentifier,
        confidence: detection.confidence,
        discoveredVia: "manual",
        evidence: detection.evidence,
      });
      console.log("\n  Recorded as a discovered company lead.");
    }
    return;
  }

  if (args.expire) {
    const expired = await runExpiry(store);
    console.log(`Expired ${expired} listing(s) past their stated deadline.`);
    return;
  }

  /**
   * `--source <id>` with no `--board` syncs every board registered against
   * that source; `--registered` does the same for every source at once.
   *
   * Neither existed before, and the gap had consequences: the only ways to
   * run ingestion from a terminal were one named board at a time, or
   * `--all`, which is a hardcoded list of five demo boards and nothing
   * else. So "sync what we actually have" was unreachable from the CLI,
   * and the only thing exercising the real boards was the worker. When all
   * 53 Greenhouse boards were disabled, nothing a person could easily run
   * would have shown it.
   */
  if (args.registered || (args.source && !args.board)) {
    const sourceIds = args.source
      ? [args.source]
      : (await store.listSources())
          .filter((s) => s.enabled)
          .map((s) => s.id);

    let synced = 0;
    /*
     * Sources whose sync threw outright, kept so the run can carry on.
     *
     * Without this, one source taking the process down meant every source
     * after it in the list was silently never attempted — and the summary
     * line at the end never printed at all, so there was nothing to say
     * which ones those were. A whole-catalogue sync is long enough that a
     * single dropped connection somewhere in the middle is normal; it
     * should cost that source, not the remainder of the alphabet.
     */
    const failed: { sourceId: string; reason: string }[] = [];

    for (const sourceId of sourceIds) {
      const boards = await store.listBoards(sourceId);
      const enabled = boards.filter((b) => b.enabled);

      if (enabled.length === 0) {
        // Said out loud, because a source with no boards otherwise
        // reports SUCCESS while fetching nothing — the quietest failure
        // in the pipeline. See `npm run boards`.
        console.log(`\n${sourceId} ... NO ENABLED BOARDS — fetches nothing`);
        continue;
      }

      process.stdout.write(`\n${sourceId} (${enabled.length} boards) ... `);

      try {
        // No `boardIdentifiers`: the pipeline then walks every enabled
        // board for the source, which is what the worker does.
        const result = await runSync({
          sourceId,
          store,
          limitPerBoard: args.limit,
        });

        synced++;
        console.log(
          `${result.status} — ${result.boardsSucceeded}/${result.boardsAttempted} boards, ` +
            `fetched ${result.itemsFetched}, created ${result.itemsCreated}, ` +
            `updated ${result.itemsUpdated}, closed ${result.itemsClosed} (${result.durationMs}ms)`,
        );

        for (const warning of result.warnings.slice(0, 5)) {
          console.log(`    warn: ${warning}`);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failed.push({ sourceId, reason });
        console.log(`FAILED — ${reason.split("\n")[0]}`);
      }
    }

    console.log(`\n${synced} source(s) synced.`);

    // Named, not counted. "3 sources failed" is the kind of summary that
    // reads as fine in a log and hides which parts of the catalogue are
    // now stale.
    if (failed.length > 0) {
      console.log(`${failed.length} source(s) failed and were skipped:`);
      for (const f of failed) {
        console.log(`  ${f.sourceId}: ${f.reason.split("\n")[0]}`);
      }
      // Carrying on past a failure must not turn a partial sync into a
      // green one. The run finishes its work and still reports failure.
      process.exitCode = 1;
    }
    console.log("");
    await printCatalog(store);
    return;
  }

  const targets = args.all
    ? DEMO_BOARDS
    : args.source && args.board
      ? [{ sourceId: args.source, board: args.board }]
      : [];

  if (targets.length === 0) {
    console.error(
      "Specify --source <id> [--board <identifier>], or --registered, or --all, or --list, or --discover <url>.",
    );
    process.exit(1);
  }

  const results = [];

  for (const target of targets) {
    const connector = getConnector(target.sourceId);
    if (!connector) {
      console.error(`Unknown source: ${target.sourceId}`);
      continue;
    }

    const validation = connector.validateBoard(target.board);
    if (!validation.ok) {
      console.error(`Invalid board "${target.board}": ${validation.reason}`);
      continue;
    }

    await store.addBoard({
      sourceId: target.sourceId,
      boardIdentifier: target.board,
      enabled: true,
    });

    process.stdout.write(
      `\n${target.sourceId}/${target.board} ... `,
    );

    const result = await runSync({
      sourceId: target.sourceId,
      store,
      boardIdentifiers: [target.board],
      limitPerBoard: args.limit,
    });

    results.push(result);

    console.log(
      `${result.status} — fetched ${result.itemsFetched}, created ${result.itemsCreated}, updated ${result.itemsUpdated}, unchanged ${result.itemsUnchanged}, rejected ${result.itemsRejected}, merged ${result.duplicatesMerged} (${result.durationMs}ms)`,
    );

    for (const warning of result.warnings.slice(0, 5)) {
      console.log(`    warn: ${warning}`);
    }
    if (result.warnings.length > 5) {
      console.log(`    ... and ${result.warnings.length - 5} more warnings`);
    }
    if (result.error) console.log(`    error: ${result.error}`);
  }

  const counts = await printCatalog(store);

  if (args.json) {
    console.log("\n" + JSON.stringify({ results, counts }, null, 2));
  }

  const sample = await store.listOpportunities(5);
  if (sample.length > 0) {
    console.log("\nSample (first 5):");
    for (const job of sample) {
      console.log(
        `  [${job.type}] ${job.title} — ${job.companyName} — ${job.location ?? "no location"}`,
      );
      console.log(`      apply: ${job.applicationUrl}`);
    }
  }
}

main().catch((error) => {
  console.error("\nIngestion failed:", error);
  process.exit(1);
});
