/**
 * One command that answers "is anything broken?".
 *
 *     npm run ops:status
 *     npm run ops:status -- --json      # for a workflow step or a cron
 *
 * ## Why this exists
 *
 * Every number below was already somewhere — in a SyncRun row, in Redis,
 * in `pg_database_size`. Being somewhere is not the same as being
 * noticed. This project spent four days with a worker logging
 * EMAXCONNSESSION 1,273 times while every check that asked "is the
 * process alive?" answered yes.
 *
 * So the failures this reports are the ones that are otherwise silent:
 * work that stopped happening rather than work that threw. A source that
 * has not synced since Tuesday produces no error anywhere — it simply
 * stops appearing in the catalogue.
 *
 * Exits non-zero when something is wrong, so a scheduled workflow can
 * use it as a check rather than as decoration.
 */
import "dotenv/config";

import { createScriptPrisma } from "../lib/db";

import { SOURCE_CATALOG } from "../../src/lib/sources/catalog";
import { getQueueHealth, isQueueEnabled } from "../../src/server/queue";

const prisma = createScriptPrisma({ max: 2 });
const asJson = process.argv.includes("--json");

/** How stale each thing may be before it counts as a problem. */
const STALE_HOURS = {
  ingestion: Number(process.env.OPS_STALE_INGESTION_HOURS ?? 12),
  extraction: Number(process.env.OPS_STALE_EXTRACTION_HOURS ?? 24),
  linkCheck: Number(process.env.OPS_STALE_LINK_HOURS ?? 48),
};

const problems: string[] = [];
const warnings: string[] = [];

function hoursSince(at: Date | null | undefined): number | null {
  if (!at) return null;
  return (Date.now() - at.getTime()) / 3_600_000;
}

function ago(at: Date | null | undefined): string {
  const h = hoursSince(at);
  if (h === null) return "never";
  if (h < 1) return `${Math.round(h * 60)}m ago`;
  if (h < 48) return `${h.toFixed(1)}h ago`;
  return `${(h / 24).toFixed(1)}d ago`;
}

async function main() {
  const report: Record<string, unknown> = {};

  /* ------------------------- last successful work ------------------------ */

  const lastIngestion = await prisma.syncRun.findFirst({
    where: { status: "SUCCESS" },
    orderBy: { finishedAt: "desc" },
    select: { sourceId: true, finishedAt: true, itemsCreated: true },
  });

  /*
   * Read from ExtractionHistory, not ExtractionRun.
   *
   * `ExtractionRun` is defined in the schema as a per-run roll-up and
   * nothing writes to it — it holds zero rows, and the first version of
   * this script reported "extraction last succeeded never" while
   * extraction was in fact running every ten minutes. `pipeline.ts`
   * records one ExtractionHistory row per listing per attempt, and that
   * is the signal that actually exists.
   *
   * "Succeeded" means a listing was really extracted. A
   * `skipped-unchanged` row proves the sweep ran, but a sweep that only
   * ever skips is indistinguishable from one doing nothing useful.
   */
  const lastExtraction = await prisma.extractionHistory.findFirst({
    where: { outcome: "extracted" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });

  const lastLinkCheck = await prisma.opportunity.findFirst({
    where: { linkCheckedAt: { not: null } },
    orderBy: { linkCheckedAt: "desc" },
    select: { linkCheckedAt: true },
  });

  const freshness = [
    ["ingestion", lastIngestion?.finishedAt ?? null, STALE_HOURS.ingestion],
    ["extraction", lastExtraction?.createdAt ?? null, STALE_HOURS.extraction],
    ["link check", lastLinkCheck?.linkCheckedAt ?? null, STALE_HOURS.linkCheck],
  ] as const;

  if (!asJson) {
    console.log("=".repeat(74));
    console.log("OPS STATUS");
    console.log("=".repeat(74));
    console.log("\nLast successful run");
  }

  for (const [label, at, limit] of freshness) {
    const h = hoursSince(at);
    const stale = h === null || h > limit;
    if (stale) {
      problems.push(
        `${label} last succeeded ${ago(at)} (threshold ${limit}h)`,
      );
    }
    if (!asJson) {
      console.log(
        `  ${label.padEnd(14)} ${ago(at).padEnd(12)} ${stale ? "STALE" : "ok"}`,
      );
    }
  }

  report.lastIngestion = lastIngestion?.finishedAt ?? null;
  report.lastExtraction = lastExtraction?.createdAt ?? null;
  report.lastLinkCheck = lastLinkCheck?.linkCheckedAt ?? null;

  /* --------------------------- source failures --------------------------- */

  const boards = await prisma.sourceBoard.findMany({
    where: { enabled: true, lastError: { not: null } },
    select: { sourceId: true, boardIdentifier: true, lastError: true },
    take: 20,
  });

  /*
   * A source whose every board errored is a different thing from one
   * board of fifty failing, and only the first is worth waking anyone.
   */
  const bySource = new Map<string, number>();
  for (const b of boards) {
    bySource.set(b.sourceId, (bySource.get(b.sourceId) ?? 0) + 1);
  }

  if (!asJson) console.log("\nSources reporting an error on a board");
  if (boards.length === 0) {
    if (!asJson) console.log("  none");
  } else {
    for (const [sourceId, count] of bySource) {
      const meta = SOURCE_CATALOG.find((s) => s.id === sourceId);
      warnings.push(`${sourceId}: ${count} board(s) with a stored error`);
      if (!asJson) {
        console.log(
          `  ${sourceId.padEnd(20)} ${String(count).padStart(3)} board(s)  ${meta?.label ?? ""}`,
        );
      }
    }
  }
  report.boardsWithErrors = boards.length;

  /* ------------------------- runs that never ended ----------------------- */

  const stuck = await prisma.syncRun.count({
    where: {
      status: "RUNNING",
      startedAt: { lt: new Date(Date.now() - 3 * 3_600_000) },
    },
  });
  if (stuck > 0) {
    warnings.push(
      `${stuck} sync run(s) left RUNNING for over 3h — the stale-run sweep will close them`,
    );
  }
  report.stuckRuns = stuck;

  /* ------------------------------- failures ------------------------------ */

  const since = new Date(Date.now() - 24 * 3_600_000);
  const failedRuns = await prisma.syncRun.count({
    where: { status: "FAILED", startedAt: { gte: since } },
  });
  const [extractionsFailed, extractionsTotal] = await Promise.all([
    prisma.extractionHistory.count({
      where: { createdAt: { gte: since }, outcome: "failed" },
    }),
    prisma.extractionHistory.count({ where: { createdAt: { gte: since } } }),
  ]);

  if (!asJson) {
    console.log("\nLast 24 hours");
    console.log(`  failed sync runs      ${failedRuns}`);
    console.log(
      `  failed extractions    ${extractionsFailed} of ${extractionsTotal} attempt(s)`,
    );
  }
  report.failedRuns24h = failedRuns;
  report.failedExtractions24h = extractionsFailed;

  /*
   * A failure rate, not just a count: ten failures out of ten thousand
   * is noise, and ten out of twelve is an outage. Only meaningful once
   * there is enough volume for a ratio to mean anything.
   */
  if (extractionsTotal >= 50 && extractionsFailed / extractionsTotal > 0.25) {
    problems.push(
      `${extractionsFailed} of ${extractionsTotal} extraction attempts failed in 24h`,
    );
  }

  /* ------------------------------- queues -------------------------------- */

  if (!asJson) console.log("\nQueues");
  if (!isQueueEnabled()) {
    if (!asJson) {
      console.log(
        "  REDIS_URL not set — scheduled work is driven by CLI/GitHub Actions.",
      );
    }
    report.queues = null;
  } else {
    try {
      const health = await getQueueHealth();
      const busy = (health ?? []).filter(
        (q) => q.waiting + q.active + q.delayed + q.failed > 0,
      );
      if (busy.length === 0) {
        if (!asJson) console.log("  all queues idle");
      }
      for (const q of busy) {
        if (!asJson) {
          console.log(
            `  ${q.name.padEnd(22)} ${q.waiting}w ${q.active}a ${q.delayed}d ${q.failed}f`,
          );
        }
        // A backlog is normal; a backlog that only grows is not. Reported
        // as a warning so a human looks, not as a failure.
        if (q.waiting > 100) {
          warnings.push(`${q.name} has ${q.waiting} jobs waiting`);
        }
      }
      report.queues = health;
    } catch (error) {
      warnings.push(
        `queue health unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!asJson) console.log("  unavailable (Redis unreachable)");
    }
  }

  /* ----------------------------- LLM budget ------------------------------ */

  const today = new Date().toISOString().slice(0, 10);
  const usage = await prisma.llmUsageDay.findFirst({
    where: { day: today },
    select: {
      provider: true,
      requests: true,
      promptTokens: true,
      completionTokens: true,
      errors: true,
      rateLimitedUntil: true,
    },
  });

  if (!asJson) {
    console.log("\nLLM budget today");
    if (!usage) {
      console.log("  no model requests today (deterministic extraction only)");
    } else {
      console.log(
        `  ${usage.provider}: ${usage.requests} request(s), ` +
          `${usage.promptTokens + usage.completionTokens} token(s), ` +
          `${usage.errors} error(s)`,
      );
      if (usage.rateLimitedUntil && usage.rateLimitedUntil > new Date()) {
        warnings.push(
          `LLM rate-limited until ${usage.rateLimitedUntil.toISOString()}`,
        );
      }
    }
  }
  report.llmToday = usage ?? null;

  /* ------------------------------ storage -------------------------------- */

  const [size] = await prisma.$queryRaw<{ bytes: bigint }[]>`
    SELECT pg_database_size(current_database()) AS bytes
  `;
  const mb = Number(size?.bytes ?? 0) / 1024 / 1024;
  const CAP_MB = 500;

  if (!asJson) {
    console.log("\nStorage");
    console.log(
      `  ${mb.toFixed(1)} MB of ${CAP_MB} MB Supabase Free (${((mb / CAP_MB) * 100).toFixed(0)}%)`,
    );
  }
  if (mb > CAP_MB) {
    problems.push(
      `database is ${mb.toFixed(0)} MB, over the ${CAP_MB} MB free-tier allowance — run npm run db:retention`,
    );
  } else if (mb > CAP_MB * 0.8) {
    warnings.push(`database is at ${((mb / CAP_MB) * 100).toFixed(0)}% of the free allowance`);
  }
  report.storageMb = Number(mb.toFixed(1));

  /* ------------------------------- verdict ------------------------------- */

  report.problems = problems;
  report.warnings = warnings;

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\n${"=".repeat(74)}`);
    if (problems.length === 0 && warnings.length === 0) {
      console.log("  Everything within thresholds.");
    }
    for (const w of warnings) console.log(`  WARN   ${w}`);
    for (const p of problems) console.log(`  PROBLEM ${p}`);
    console.log("=".repeat(74));
  }

  await prisma.$disconnect();
  // Warnings do not fail the check; a problem does.
  if (problems.length > 0) process.exit(1);
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
