import "dotenv/config";

import { getPrisma } from "../src/server/db";

/**
 * Board inventory and repair.
 *
 *   npm run boards                  # what is registered, and what is off
 *   npm run boards -- --reenable    # switch dormant boards back on
 *
 * ## Why the repair exists
 *
 * A source with no enabled boards fetches nothing, and reports SUCCESS
 * while doing it — a run with zero boards has nothing to fail at. That is
 * the quietest failure in the whole ingestion path: the admin page stays
 * green, the catalog stops refreshing, and the listings age out one by one
 * until the source looks like it never worked.
 *
 * It was found in the live database exactly that way. All 53 Greenhouse
 * boards were disabled while the source itself was still enabled and
 * healthy. Greenhouse was the largest source in the catalog — 1,673 of
 * 7,776 visible listings — and it had not fetched anything for a day.
 *
 * ## Which boards this will switch back on, and which it will not
 *
 * Only boards disabled with **no recorded error**.
 *
 * The pipeline disables a board in exactly one place: when the connector
 * raises BoardNotFoundError, meaning the board no longer exists upstream.
 * That path always writes `lastError`. So a disabled board carrying an
 * error was turned off for a stated reason, and is left alone; a disabled
 * board with a clean record was turned off by something that did not say
 * why, and is a candidate.
 *
 * This is safe to get wrong in one direction only, which is why the rule
 * is drawn here: if a board really is dead, the next sync raises
 * BoardNotFoundError and disables it again, with the reason recorded this
 * time. Re-enabling costs one wasted request. Leaving a healthy board off
 * costs the whole source.
 */

interface Args {
  reenable: boolean;
  source: string | null;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--source");
  return {
    reenable: argv.includes("--reenable"),
    source: i === -1 ? null : argv[i + 1],
  };
}

async function main() {
  const args = parseArgs();
  const db = getPrisma();

  const where = args.source ? { sourceId: args.source } : {};

  const boards = await db.sourceBoard.findMany({
    where,
    select: {
      id: true,
      sourceId: true,
      boardIdentifier: true,
      enabled: true,
      lastError: true,
      consecutiveFailures: true,
      lastJobCount: true,
      lastSuccessfulSyncAt: true,
    },
    orderBy: [{ sourceId: "asc" }, { boardIdentifier: "asc" }],
  });

  const bySource = new Map<
    string,
    { on: number; off: number; dormant: number; disabledWithReason: number }
  >();

  for (const b of boards) {
    const row = bySource.get(b.sourceId) ?? {
      on: 0,
      off: 0,
      dormant: 0,
      disabledWithReason: 0,
    };
    if (b.enabled) row.on++;
    else {
      row.off++;
      if (b.lastError) row.disabledWithReason++;
      else row.dormant++;
    }
    bySource.set(b.sourceId, row);
  }

  console.log("\nsource              enabled  disabled   of those: dormant / with a reason");
  for (const [sourceId, row] of [...bySource].sort(
    (a, b) => b[1].on + b[1].off - (a[1].on + a[1].off),
  )) {
    const flag = row.on === 0 && row.off > 0 ? "  <- fetches nothing" : "";
    console.log(
      `  ${sourceId.padEnd(18)} ${String(row.on).padStart(5)} ${String(row.off).padStart(9)}` +
        `      ${String(row.dormant).padStart(7)} / ${row.disabledWithReason}${flag}`,
    );
  }

  /** Disabled, with nothing on the record to say why. */
  const dormant = boards.filter((b) => !b.enabled && !b.lastError);

  if (dormant.length === 0) {
    console.log("\nNo dormant boards. Nothing to repair.\n");
    return;
  }

  console.log(`\n${dormant.length} dormant board(s) — disabled, no reason recorded:`);
  for (const b of dormant.slice(0, 20)) {
    console.log(
      `  ${b.sourceId.padEnd(16)} ${b.boardIdentifier.padEnd(22)}` +
        ` last fetched ${b.lastJobCount ?? "?"} jobs` +
        ` on ${b.lastSuccessfulSyncAt?.toISOString().slice(0, 10) ?? "never"}`,
    );
  }
  if (dormant.length > 20) console.log(`  ... and ${dormant.length - 20} more`);

  if (!args.reenable) {
    console.log("\nRe-run with --reenable to switch these back on.\n");
    return;
  }

  const { count } = await db.sourceBoard.updateMany({
    where: { id: { in: dormant.map((b) => b.id) } },
    data: { enabled: true },
  });

  console.log(
    `\n${count} board(s) re-enabled. Sync the affected sources to confirm;` +
      " any board that really is gone will disable itself again, with the" +
      " reason recorded this time.\n",
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Board inventory failed:", error);
    process.exit(1);
  });
