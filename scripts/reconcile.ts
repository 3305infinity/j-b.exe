/**
 * Source-by-source reconciliation of an ingestion window.
 *
 * Answers one question: for every registered source, what did the last
 * run actually do, and what is in the catalogue because of it?
 *
 *     npm run reconcile -- --since 2026-12-10T14:00:00Z
 *
 * ## What this deliberately does not do
 *
 * It never reports fetched rows as new opportunities. `itemsFetched` is
 * how many postings a source handed over; most of them are ones we
 * already had. Only `itemsCreated` is new, and only the sole-source
 * column below is *uniquely* new.
 *
 * It never calls a source healthy because rows from it exist. Rows
 * persist after a source breaks; the status here comes from the run in
 * the window, and a source with no run in the window is reported as not
 * attempted rather than quietly skipped.
 *
 * It reads `SyncRun` rows, which are written by real syncs against this
 * database. Runs started against the in-memory store never land here, so
 * a test run cannot inflate these figures.
 *
 * Counts use the same predicates as the site: `VISIBLE` for active, and
 * the catalogue's own scope rules for India and remote-open-to-India, so
 * a number in this report means the same thing as the number a user sees.
 */

// Loads DATABASE_URL before anything reads it. Without this the script
// built a client with an undefined password and failed in SASL auth.
import "dotenv/config";

import { VISIBLE } from "@/server/catalog/where";
import { getPrisma } from "@/server/db";

/*
 * The shared client, not a second one.
 *
 * An own `new PrismaClient` here would open its own pool outside the
 * five-connection budget that keeps every process inside Supabase's
 * 15-client cap, and would miss the connect and statement timeouts that
 * stop a dropped connection hanging a run forever.
 */
const db = getPrisma();

/** Active, as the site defines it. */
const ACTIVE = { lifecycle: { in: VISIBLE as unknown as never[] } };

/** India-based, as the `india` scope defines it. */
const IN_INDIA = { country: "India" };

/**
 * Remote and explicitly open to India, as the `remote-india` scope
 * defines it: the employer's own words, never inferred from "remote".
 */
const REMOTE_INDIA = {
  mode: "REMOTE" as never,
  OR: [
    { country: "India" },
    { location: { contains: "india", mode: "insensitive" as const } },
  ],
};

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

function pad(s: string | number, n: number) {
  return String(s).padEnd(n);
}

function num(n: number) {
  return n.toLocaleString("en-IN");
}

async function main() {
  const sinceArg = arg("since");

  /*
   * Default window: the earliest run that began in the last 24 hours.
   * Reported out loud, because every figure below depends on it and a
   * silently-chosen window is how a reconciliation becomes fiction.
   */
  let since: Date;
  if (sinceArg) {
    since = new Date(sinceArg);
    if (Number.isNaN(since.getTime())) {
      console.error(`--since is not a date: ${sinceArg}`);
      process.exit(1);
    }
  } else {
    const earliest = await db.syncRun.findFirst({
      where: { startedAt: { gte: new Date(Date.now() - 24 * 3600_000) } },
      orderBy: { startedAt: "asc" },
      select: { startedAt: true },
    });
    if (!earliest) {
      console.error("No sync runs in the last 24h. Pass --since <ISO>.");
      process.exit(1);
    }
    since = earliest.startedAt;
  }

  console.log(`\nReconciliation window: ${since.toISOString()} → now\n`);

  const sources = await db.source.findMany({ orderBy: { id: "asc" } });

  // One run per source in the window: the most recent. Earlier retries in
  // the same window are counted separately and called out.
  const runs = await db.syncRun.findMany({
    where: { startedAt: { gte: since } },
    orderBy: { startedAt: "desc" },
  });

  const latest = new Map<string, (typeof runs)[number]>();
  const attempts = new Map<string, number>();
  for (const r of runs) {
    attempts.set(r.sourceId, (attempts.get(r.sourceId) ?? 0) + 1);
    if (!latest.has(r.sourceId)) latest.set(r.sourceId, r);
  }

  /* ----------------------------- per source ----------------------------- */

  console.log("PER SOURCE\n");

  const notAttempted: string[] = [];
  const partial: string[] = [];
  const failed: { id: string; reason: string }[] = [];

  for (const source of sources) {
    const run = latest.get(source.id);

    // Every source gets a line, including the ones that never ran. A
    // source missing from a report is indistinguishable from a source
    // that had nothing to do.
    if (!run) {
      notAttempted.push(source.id);
      const lastOk = await db.syncRun.findFirst({
        where: { sourceId: source.id, status: "SUCCESS" },
        orderBy: { startedAt: "desc" },
        select: { startedAt: true },
      });
      console.log(
        `  ${pad(source.id, 18)} NOT ATTEMPTED in window` +
          `  (last success: ${lastOk ? lastOk.startedAt.toISOString() : "never"})`,
      );
      continue;
    }

    const boardsOk = run.boardsSucceeded === run.boardsAttempted;
    const completed =
      run.status === "SUCCESS" && boardsOk
        ? "Yes"
        : run.status === "RUNNING"
          ? "No (did not finish)"
          : run.status === "SUCCESS"
            ? "Partial"
            : "No";

    if (completed === "Partial") partial.push(source.id);
    if (run.status === "FAILED" || run.status === "RUNNING") {
      failed.push({
        id: source.id,
        reason: run.error ?? "no error recorded; run never finished",
      });
    }

    // India figures are counted from the catalogue, not from the run —
    // a run reports what it wrote, this reports what is there now.
    const [indiaActive, lastOk] = await Promise.all([
      db.opportunity.count({
        where: {
          ...ACTIVE,
          ...IN_INDIA,
          sources: { some: { sourceId: source.id, disappearedAt: null } },
        },
      }),
      db.syncRun.findFirst({
        where: { sourceId: source.id, status: "SUCCESS" },
        orderBy: { startedAt: "desc" },
        select: { startedAt: true },
      }),
    ]);

    const retries = (attempts.get(source.id) ?? 1) - 1;

    console.log(`  ${source.id}`);
    console.log(
      `    attempted Yes   completed ${completed}   status ${run.status}` +
        (retries > 0 ? `   (+${retries} earlier attempt(s) in window)` : ""),
    );
    console.log(
      `    boards ${run.boardsSucceeded}/${run.boardsAttempted}` +
        `   fetched ${num(run.itemsFetched)}` +
        `   created ${num(run.itemsCreated)}` +
        `   updated ${num(run.itemsUpdated)}` +
        `   unchanged ${num(run.itemsUnchanged)}`,
    );
    console.log(
      `    duplicates merged ${num(run.duplicatesMerged)}` +
        `   rejected ${num(run.itemsRejected)}` +
        `   closed ${num(run.itemsClosed)}` +
        `   reopened ${num(run.itemsReopened)}`,
    );
    console.log(
      `    India active ${num(indiaActive)}` +
        `   duration ${run.durationMs === null ? "—" : `${Math.round(run.durationMs / 1000)}s`}` +
        `   last success ${lastOk ? lastOk.startedAt.toISOString() : "never"}`,
    );
    if (run.error) {
      console.log(`    FAILURE: ${run.error.split("\n")[0]}`);
    }
    for (const w of run.warnings.slice(0, 3)) {
      console.log(`    warn: ${w.slice(0, 160)}`);
    }
    console.log("");
  }

  /* ------------------------------- totals ------------------------------- */

  const [
    activeNow,
    activeBefore,
    addedInWindow,
    indiaTotal,
    remoteIndiaTotal,
  ] = await Promise.all([
    db.opportunity.count({ where: ACTIVE }),
    // Active now and already present when the window opened. Not
    // "active then" — lifecycle is not versioned, so that figure is not
    // recoverable and is not guessed here.
    db.opportunity.count({ where: { ...ACTIVE, createdAt: { lt: since } } }),
    db.opportunity.count({ where: { ...ACTIVE, createdAt: { gte: since } } }),
    db.opportunity.count({ where: { ...ACTIVE, ...IN_INDIA } }),
    db.opportunity.count({ where: { ...ACTIVE, ...REMOTE_INDIA } }),
  ]);

  console.log("TOTALS\n");
  console.log(`  active unique opportunities now            ${num(activeNow)}`);
  console.log(
    `  of those, present before the window        ${num(activeBefore)}`,
  );
  console.log(
    `  of those, created during the window        ${num(addedInWindow)}`,
  );
  console.log(`  India-based active                         ${num(indiaTotal)}`);
  console.log(
    `  remote AND explicitly open to India        ${num(remoteIndiaTotal)}`,
  );
  console.log(
    `\n  Note: "before" is measured as still-active rows created before the\n` +
      `  window opened, not as a snapshot taken then. Rows closed during the\n` +
      `  window are in neither column, so the two do not sum to the total.\n`,
  );

  /* -------------------- source-wise unique contribution -------------------- */

  console.log("SOURCE-WISE CONTRIBUTION TO UNIQUE LISTINGS\n");
  console.log(`  ${pad("source", 18)} ${pad("linked", 10)} sole-source`);

  for (const source of sources) {
    const linked = await db.opportunity.count({
      where: {
        ...ACTIVE,
        sources: { some: { sourceId: source.id, disappearedAt: null } },
      },
    });
    if (linked === 0) continue;

    // Opportunities this source is the only live supplier of — what the
    // catalogue would lose if it went away. The `linked` column
    // double-counts across sources by design; this one does not.
    const sole = await db.opportunity.count({
      where: {
        ...ACTIVE,
        sources: { some: { sourceId: source.id, disappearedAt: null } },
        NOT: {
          sources: {
            some: { sourceId: { not: source.id }, disappearedAt: null },
          },
        },
      },
    });

    console.log(
      `  ${pad(source.id, 18)} ${pad(num(linked), 10)} ${num(sole)}`,
    );
  }

  /* ------------------------------ exceptions ------------------------------ */

  console.log("\nEXCEPTIONS\n");

  console.log(
    notAttempted.length === 0
      ? "  not attempted: none"
      : `  not attempted (${notAttempted.length}): ${notAttempted.join(", ")}`,
  );
  console.log(
    partial.length === 0
      ? "  partial completion: none"
      : `  partial completion (${partial.length}): ${partial.join(", ")}`,
  );
  if (failed.length === 0) {
    console.log("  failed: none");
  } else {
    console.log(`  failed (${failed.length}):`);
    for (const f of failed) console.log(`    ${f.id}: ${f.reason}`);
  }

  // Writes the pipeline gave up on after its retries. These are the only
  // listings a source handed over that are genuinely absent.
  const writeFailures = runs.flatMap((r) =>
    r.warnings
      .filter((w) => w.includes("could not be written"))
      .map((w) => `${r.sourceId}: ${w.slice(0, 200)}`),
  );
  console.log(
    writeFailures.length === 0
      ? "  failed database writes: none reported"
      : `  failed database writes (${writeFailures.length}):`,
  );
  for (const w of writeFailures) console.log(`    ${w}`);

  console.log("");
  await db.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await db.$disconnect();
  process.exit(1);
});
