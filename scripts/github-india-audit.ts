/**
 * What would enabling the Simplify feeds actually put in the catalogue?
 *
 *     npm run github-india-audit
 *
 * The catalogue note on `simplifyinternships` says the source is off
 * because it "adds several thousand listings that are overwhelmingly
 * US-based, and that is a catalogue decision rather than a technical
 * one". This puts a number on "overwhelmingly" so the decision can be
 * made on the measurement rather than on the adjective, and prints the
 * live source rows so the catalogue default and the database state can
 * be compared — they are allowed to differ, and knowing which one is in
 * force matters before anything is scheduled.
 *
 * Read-only. It writes nothing and schedules nothing.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { resolveCountry } from "../src/server/ingestion/country";
import { classifyIndiaRelevance } from "../src/server/ingestion/india-relevance";
import { createHttpClient } from "../src/server/ingestion/http";
import {
  rejectionReason,
  SIMPLIFY_FEEDS,
  simplifyRawUrl,
} from "../src/server/ingestion/connectors/github-jobs";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

interface Listing {
  title?: string;
  locations?: string[];
  active?: boolean;
  is_visible?: boolean;
}

const SOURCE_IDS = Object.keys(SIMPLIFY_FEEDS);

async function liveState() {
  console.log("=".repeat(78));
  console.log("LIVE SOURCE STATE");
  console.log("=".repeat(78));

  const rows = await prisma.source.findMany({
    where: { id: { in: SOURCE_IDS } },
  });

  if (rows.length === 0) {
    console.log("No Source rows exist for either feed — never synced.");
  }
  for (const r of rows) {
    console.log(
      `${r.id}\n  enabled=${r.enabled} ` +
        `interval=${r.syncIntervalMinutes}m maxItems=${r.maxItemsPerRun}\n` +
        `  lastSyncStartedAt=${r.lastSyncStartedAt?.toISOString() ?? "never"}`,
    );
  }

  /*
   * Counted on the join table, not on Opportunity. A listing can carry
   * several sources — that is the whole point of the dedupe ladder — so
   * "how many opportunities came from this feed" is a question about
   * `OpportunitySource` rows, and `isPrimary` separates the ones this
   * feed actually supplies from the ones it merely corroborates.
   */
  const counts = await prisma.opportunitySource.groupBy({
    by: ["sourceId", "isPrimary"],
    _count: { _all: true },
    where: { sourceId: { in: SOURCE_IDS } },
  });
  console.log("\nOpportunity-source links already attributed to these feeds:");
  if (counts.length === 0) console.log("  none");
  for (const c of counts) {
    console.log(
      `  ${c.sourceId}: ${c._count._all} (${c.isPrimary ? "primary" : "secondary"})`,
    );
  }
}

async function feedShape() {
  console.log("\n" + "=".repeat(78));
  console.log("WHAT THE FEEDS WOULD ADD, BY STATED LOCATION");
  console.log("=".repeat(78));

  const http = createHttpClient({ minIntervalMs: 2000, timeoutMs: 60_000 });

  for (const [id, feed] of Object.entries(SIMPLIFY_FEEDS)) {
    const data = await http.getJson<Listing[]>(simplifyRawUrl(feed));
    const open = data.filter((e) => rejectionReason(e) === null);

    const tally = new Map<string, number>();
    const indiaCities = new Map<string, number>();

    for (const entry of open) {
      const locations = (entry.locations ?? []).filter(Boolean);
      const first = locations[0] ?? null;
      const verdict = classifyIndiaRelevance({
        location: first,
        country: first ? resolveCountry(first) : null,
        description: locations.join("; "),
        title: entry.title ?? null,
      });
      tally.set(verdict.relevance, (tally.get(verdict.relevance) ?? 0) + 1);
      if (verdict.relevance === "india" && first) {
        indiaCities.set(first, (indiaCities.get(first) ?? 0) + 1);
      }
    }

    const pct = (n: number) =>
      open.length === 0 ? "0%" : `${((n / open.length) * 100).toFixed(1)}%`;

    console.log(`\n${id}  (${feed.repo})`);
    console.log(`  published ${data.length}, open and usable ${open.length}`);
    for (const bucket of [
      "india",
      "remote-india",
      "global-india-eligible",
      "global",
      "unknown",
    ] as const) {
      const n = tally.get(bucket) ?? 0;
      console.log(`    ${bucket.padEnd(24)} ${String(n).padStart(6)}  ${pct(n)}`);
    }
    if (indiaCities.size > 0) {
      console.log(
        `  India locations named: ${[...indiaCities]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([c, n]) => `${c} (${n})`)
          .join(", ")}`,
      );
    }
  }
}

async function main() {
  await liveState();
  await feedShape();
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
