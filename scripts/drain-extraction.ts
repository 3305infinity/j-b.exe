/**
 * Drains the intelligence extraction backlog, in bounded batches.
 *
 *     npm run drain                          # report, change nothing
 *     npm run drain -- --run --limit 50      # process 50 listings
 *     npm run drain -- --run                 # process everything eligible
 *     npm run drain -- --run --include-closed
 *
 * Options:
 *   --limit N        stop after N listings (default: no limit)
 *   --batch N        listings per batch (default 25)
 *   --concurrency N  batches in flight (default 2; see the pool note)
 *   --include-closed also process CLOSED/EXPIRED listings
 *   --max-attempts N give up on a listing after N failures (default 3)
 *   --with-llm       allow model enrichment of fields the rules left
 *                    unknown (off by default; a no-op with no provider)
 *
 * ## Why this exists rather than "start the worker"
 *
 * The backlog was never a worker that fell behind. `scheduleAllSources`
 * registers the sweep that feeds extraction, and it is called from
 * `scripts/worker.ts` alone — a process that is not running here. The
 * queue is empty, every scheduler count is zero, and a consumer with no
 * producer stays idle however healthy it is.
 *
 * So this drains directly, without Redis, which also makes it resumable:
 * it reads what still needs extraction *now*, so stopping it at any point
 * and running it again simply continues.
 *
 * ## The pool is the binding constraint
 *
 * Supabase's session pooler caps this project at 15 clients in total, and
 * 97 of the recorded extraction failures are that cap being hit
 * (`EMAXCONNSESSION`). Concurrency here is therefore deliberately low and
 * multiplied against `DATABASE_POOL_MAX`, not against CPU count. Two
 * batches at a time against a pool of 3 leaves room for the dev server.
 */
import "dotenv/config";

import { createScriptPrisma } from "./lib/db";


import { EXTRACTION_VERSION } from "../src/server/intelligence/extract";
import { processBatch } from "../src/server/intelligence/pipeline";
import { PrismaIntelligenceStore } from "../src/server/intelligence/store/prisma-store";
import { salaryToNumber } from "../src/lib/salary";

/*
 * Wrapped in the project's own retry extension, so a connection that was
 * never established is replayed rather than killing a long run. It stands
 * aside inside a transaction, which is what we want: the intelligence
 * save is transactional and must not have individual statements replayed
 * under it.
 */
const prisma = createScriptPrisma();

/**
 * Survive an outage that outlasts the per-statement retry.
 *
 * A first run of this drain reached 579 listings and then died outright
 * because Supabase became unreachable for several minutes. The work done
 * was not lost — the drain is resumable by construction — but a run that
 * has to be restarted by hand is not much of a drain. Sustained
 * unavailability is now waited out, with a ceiling so that a genuinely
 * dead database still ends the run instead of spinning forever.
 */
async function resilient<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const backoff = [2_000, 5_000, 15_000, 30_000, 60_000];
  let lastError: unknown;

  for (let attempt = 0; attempt <= backoff.length; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const message = String(error);
      const transient =
        message.includes("P1001") ||
        message.includes("DatabaseNotReachable") ||
        message.includes("Can't reach database") ||
        message.includes("ECONNRESET") ||
        message.includes("ETIMEDOUT") ||
        message.includes("EMAXCONNSESSION") ||
        message.includes("max clients reached");

      if (!transient || attempt === backoff.length) throw error;

      const wait = backoff[attempt];
      console.log(
        `\n  ${label} failed (${message.slice(0, 80)}); retrying in ${wait / 1000}s`,
      );
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastError;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
function num(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = Number(process.argv[i + 1]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const RUN = flag("run");
const INCLUDE_CLOSED = flag("include-closed");
/**
 * Opt in to model enrichment. Off by default, which is how this script
 * has always behaved.
 *
 * Deterministic extraction runs either way and runs first; the model is
 * only ever asked about fields the rules left unknown, and
 * `enhanceWithLlm` returns immediately with "Rules extraction left no
 * gaps" when there are none. With no provider configured this flag
 * changes nothing at all, so it is safe to pass unconditionally from a
 * scheduled workflow.
 */
const WITH_LLM = flag("with-llm");
const LIMIT = num("limit", Number.POSITIVE_INFINITY);
const BATCH = num("batch", 25);
const CONCURRENCY = num("concurrency", 2);
const MAX_ATTEMPTS = num("max-attempts", 3);
/** How far back a failure still counts against a listing. */
const FAILURE_WINDOW_HOURS = num("failure-window-hours", 12);

/** Lifecycles worth spending extraction on. */
const LIVE = ["NEW", "ACTIVE", "REOPENED"] as const;

interface Outcome {
  extracted: number;
  skippedUnchanged: number;
  failed: number;
  review: number;
}

function heading(t: string) {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

/**
 * Listings that have failed too often already.
 *
 * Without this a permanently-poisoned record is retried on every run
 * forever, and because a batch stops being useful once it is mostly
 * retries, one bad record degrades the drain for everything behind it.
 * Such records are not marked done — they are reported, by id, with the
 * error that stopped them.
 *
 * ## Why only recent failures count
 *
 * A failure is evidence about the code that was running when it
 * happened. The 1,235 unique-constraint failures and the 97 pool-exhaustion
 * failures on record were both caused by defects that have since been
 * fixed, and holding them against a listing would strand it permanently
 * for a reason that no longer exists. So the window is recent by default:
 * a listing failing *now* is poisoned; one that failed a week ago under
 * different code deserves another attempt.
 */
async function terminalFailures(): Promise<Map<string, string>> {
  const since = new Date(Date.now() - FAILURE_WINDOW_HOURS * 3600_000);

  const rows = await prisma.extractionHistory.groupBy({
    by: ["opportunityId"],
    where: {
      status: "FAILED",
      createdAt: { gte: since },
      // A record that has since succeeded is not being held back by its
      // history, and listing it as "not retried" would be false.
      opportunity: { intelligence: { is: null } },
    },
    _count: { opportunityId: true },
    having: { opportunityId: { _count: { gte: MAX_ATTEMPTS } } },
  });

  const out = new Map<string, string>();
  for (const r of rows) {
    const last = await prisma.extractionHistory.findFirst({
      where: {
        opportunityId: r.opportunityId,
        status: "FAILED",
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      select: { error: true },
    });
    out.set(
      r.opportunityId,
      `${r._count.opportunityId} failure(s) in the last ${FAILURE_WINDOW_HOURS}h; last: ${(last?.error ?? "(no message)").replace(/\s+/g, " ").slice(0, 120)}`,
    );
  }
  return out;
}

async function main() {
  const store = new PrismaIntelligenceStore(prisma);

  /* ------------------------------ diagnose ------------------------------ */

  heading("Backlog");

  const total = await prisma.opportunity.count();
  const done = await prisma.opportunity.count({
    where: { intelligence: { isNot: null } },
  });
  const pendingAll = total - done;

  const pendingLive = await prisma.opportunity.count({
    where: { intelligence: { is: null }, lifecycle: { in: [...LIVE] } },
  });
  const pendingDead = pendingAll - pendingLive;

  console.log(`  opportunities      ${total}`);
  console.log(`  already extracted  ${done}`);
  console.log(`  pending            ${pendingAll}`);
  console.log(`    live             ${pendingLive}`);
  console.log(`    closed/expired   ${pendingDead}${INCLUDE_CLOSED ? " (included)" : " (skipped — pass --include-closed)"}`);

  const terminal = await terminalFailures();
  console.log(`  at/over ${MAX_ATTEMPTS} failures  ${terminal.size} (will be reported, not retried)`);

  if (!RUN) {
    console.log("\nDry run. Pass --run to process.");
    return;
  }

  /* ------------------------------- drain -------------------------------- */

  heading(
    `Draining (batch=${BATCH} concurrency=${CONCURRENCY} limit=${LIMIT === Infinity ? "none" : LIMIT})`,
  );

  const started = Date.now();
  const totals: Outcome = { extracted: 0, skippedUnchanged: 0, failed: 0, review: 0 };
  const failures: { id: string; error: string }[] = [];
  let seen = 0;
  let cursor: string | undefined;
  let exhausted = false;

  while (!exhausted && seen < LIMIT) {
    /*
     * Keyset pagination on id, not offset: rows gain intelligence as we
     * go, so an offset into a shrinking result set would skip listings.
     * Reading forward by id visits each one exactly once.
     */
    const pageSize = Math.min(BATCH * CONCURRENCY, LIMIT - seen);
    const page = await resilient("page read", () =>
      prisma.opportunity.findMany({
      where: {
        intelligence: { is: null },
        ...(INCLUDE_CLOSED ? {} : { lifecycle: { in: [...LIVE] } }),
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: "asc" },
      take: pageSize,
      select: {
        id: true,
        title: true,
        descriptionText: true,
        descriptionHtml: true,
        applicationUrl: true,
        skills: true,
        salaryMin: true,
        salaryMax: true,
        salaryCurrency: true,
        salaryPeriod: true,
        salaryRaw: true,
        mode: true,
        type: true,
        location: true,
        deadline: true,
      },
      }),
    );

    if (page.length === 0) {
      exhausted = true;
      break;
    }
    cursor = page[page.length - 1].id;

    const eligible = page.filter((row) => !terminal.has(row.id));
    seen += page.length;

    const inputs = eligible.map((row) => ({
      opportunityId: row.id,
      title: row.title,
      descriptionText: row.descriptionText,
      descriptionHtml: row.descriptionHtml,
      applicationUrl: row.applicationUrl,
      source: {
        skills: row.skills,
        // BIGINT columns; the pipeline works in number.
        salaryMin: salaryToNumber(row.salaryMin),
        salaryMax: salaryToNumber(row.salaryMax),
        salaryCurrency: row.salaryCurrency,
        salaryPeriod: row.salaryPeriod,
        salaryRaw: row.salaryRaw,
        workMode: row.mode,
        employmentType: row.type,
        location: row.location,
        deadline: row.deadline?.toISOString() ?? null,
      },
    }));

    // Split into batches and run a bounded number at a time. Each batch is
    // sequential inside itself, so in-flight DB work is CONCURRENCY-wide,
    // never page-wide.
    const batches: (typeof inputs)[] = [];
    for (let i = 0; i < inputs.length; i += BATCH) {
      batches.push(inputs.slice(i, i + BATCH));
    }

    for (let i = 0; i < batches.length; i += CONCURRENCY) {
      const slice = batches.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        slice.map((batch) =>
          resilient("batch", () =>
            processBatch(batch, { store, rulesOnly: !WITH_LLM }),
          ).catch((error) => {
            // A whole batch failing is itself an outcome worth recording,
            // not a reason to abandon the drain. The listings in it keep
            // their pending state and are picked up by the next run.
            console.log(`\n  batch abandoned: ${String(error).slice(0, 140)}`);
            return null;
          }),
        ),
      );

      for (const r of results) {
        if (!r) continue;
        totals.extracted += r.extracted;
        totals.skippedUnchanged += r.skipped;
        totals.failed += r.failed;
        totals.review += r.queuedForReview;
        for (const one of r.results) {
          if (one.outcome === "failed") {
            failures.push({
              id: one.opportunityId,
              error: (one.error ?? "(no message)").replace(/\s+/g, " ").slice(0, 160),
            });
          }
        }
      }

      const elapsed = (Date.now() - started) / 1000;
      const rate = totals.extracted / Math.max(elapsed, 0.001);
      process.stdout.write(
        `\r  ${totals.extracted} extracted, ${totals.failed} failed, ${totals.skippedUnchanged} unchanged — ${rate.toFixed(1)}/s, ${Math.round(elapsed)}s elapsed   `,
      );
    }
  }

  const elapsed = (Date.now() - started) / 1000;
  console.log("");

  /* ------------------------------- report ------------------------------- */

  heading("Result");

  const doneAfter = await prisma.opportunity.count({
    where: { intelligence: { isNot: null } },
  });
  const pendingAfter = (await prisma.opportunity.count()) - doneAfter;
  const pendingLiveAfter = await prisma.opportunity.count({
    where: { intelligence: { is: null }, lifecycle: { in: [...LIVE] } },
  });

  console.log(`  extracted          ${totals.extracted}`);
  console.log(`  unchanged (skip)   ${totals.skippedUnchanged}`);
  console.log(`  failed             ${totals.failed}`);
  console.log(`  queued for review  ${totals.review}`);
  console.log(`  duration           ${Math.round(elapsed)}s`);
  console.log(
    `  throughput         ${(totals.extracted / Math.max(elapsed, 0.001)).toFixed(1)} listings/s`,
  );
  console.log(`\n  pending before     ${pendingAll}  (live ${pendingLive})`);
  console.log(`  pending after      ${pendingAfter}  (live ${pendingLiveAfter})`);
  console.log(`  extraction version ${EXTRACTION_VERSION}`);

  if (failures.length > 0) {
    heading(`Failures this run (${failures.length})`);
    const byError = new Map<string, string[]>();
    for (const f of failures) {
      const key = f.error.slice(0, 90);
      byError.set(key, [...(byError.get(key) ?? []), f.id]);
    }
    for (const [error, ids] of [...byError].sort((a, b) => b[1].length - a[1].length)) {
      console.log(`  ${ids.length}x ${error}`);
      console.log(`      e.g. ${ids.slice(0, 3).join(", ")}`);
    }
  }

  if (terminal.size > 0) {
    heading(`Not retried — at or over ${MAX_ATTEMPTS} prior failures (${terminal.size})`);
    for (const [id, why] of [...terminal].slice(0, 20)) {
      console.log(`  ${id}: ${why}`);
    }
    if (terminal.size > 20) console.log(`  ... and ${terminal.size - 20} more`);
  }

  if (!INCLUDE_CLOSED && pendingAfter > pendingLiveAfter) {
    heading("Deliberately skipped");
    console.log(
      `  ${pendingAfter - pendingLiveAfter} closed/expired listing(s) were not extracted.`,
    );
    console.log(
      "  They are not shown in the product, so enriching them spends the",
    );
    console.log(
      "  connection budget on rows nobody reads. Pass --include-closed to do them.",
    );
  }
}

void main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().then(() => process.exit()));
