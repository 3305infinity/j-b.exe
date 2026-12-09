/**
 * Production readiness report.
 *
 *   npm run report
 *   npm run report -- --json
 *
 * Every number here is counted from a row in the live database at the
 * moment it runs. Nothing is cached, estimated, or carried over from a
 * previous report. Where a figure genuinely is not known — a source that
 * has never synced, a listing whose link has not been checked yet — it is
 * reported as unknown rather than as zero, because those mean different
 * things to anyone reading this.
 */
import "dotenv/config";

import { SOURCE_CATALOG } from "../src/lib/sources/catalog";
import { runnableConnectors } from "../src/server/ingestion/registry";
import { getPrisma } from "../src/server/db";

/** Source ids with a real connector behind them, not just a catalog entry. */
const IMPLEMENTED = new Set(runnableConnectors().map((c) => c.meta.id));

const VISIBLE = `('NEW','ACTIVE','REOPENED')`;

function pct(n: number, total: number): string {
  if (total === 0) return "—";
  return `${((n / total) * 100).toFixed(1)}%`;
}

function pad(v: string | number, w: number): string {
  return String(v).padEnd(w);
}

function rpad(v: string | number, w: number): string {
  return String(v).padStart(w);
}

async function main() {
  const db = getPrisma();
  const json = process.argv.includes("--json");

  /* ---------------------- B. source coverage ------------------------- */

  const boardsBySource = await db.sourceBoard.groupBy({
    by: ["sourceId"],
    _count: true,
  });

  const persistedBySource = await db.opportunitySource.groupBy({
    by: ["sourceId"],
    _count: true,
  });

  // Active listings this source currently contributes.
  const activeBySource = await db.$queryRawUnsafe<
    { sourceId: string; n: bigint }[]
  >(`
    SELECT os."sourceId", count(DISTINCT o.id)::bigint AS n
    FROM "OpportunitySource" os
    JOIN "Opportunity" o ON o.id = os."opportunityId"
    WHERE o.lifecycle::text IN ${VISIBLE}
    GROUP BY os."sourceId"
  `);

  // Active listings for which this source is the ONLY source — what would
  // be lost if the source disappeared.
  const uniqueBySource = await db.$queryRawUnsafe<
    { sourceId: string; n: bigint }[]
  >(`
    SELECT os."sourceId", count(*)::bigint AS n
    FROM "OpportunitySource" os
    JOIN "Opportunity" o ON o.id = os."opportunityId"
    WHERE o.lifecycle::text IN ${VISIBLE}
      AND (SELECT count(*) FROM "OpportunitySource" x
           WHERE x."opportunityId" = o.id) = 1
    GROUP BY os."sourceId"
  `);

  const indiaBySource = await db.$queryRawUnsafe<
    { sourceId: string; n: bigint }[]
  >(`
    SELECT os."sourceId", count(DISTINCT o.id)::bigint AS n
    FROM "OpportunitySource" os
    JOIN "Opportunity" o ON o.id = os."opportunityId"
    WHERE o.lifecycle::text IN ${VISIBLE} AND o.country = 'India'
    GROUP BY os."sourceId"
  `);

  const lastSuccess = await db.$queryRawUnsafe<
    { sourceId: string; at: Date | null }[]
  >(`
    SELECT "sourceId", max("finishedAt") AS at
    FROM "SyncRun"
    WHERE status::text IN ('SUCCESS','PARTIAL')
    GROUP BY "sourceId"
  `);

  const num = (
    rows: { sourceId: string; n: bigint }[],
    id: string,
  ): number => Number(rows.find((r) => r.sourceId === id)?.n ?? 0);

  const sources = SOURCE_CATALOG.map((meta) => {
    const boards =
      boardsBySource.find((b) => b.sourceId === meta.id)?._count ?? 0;
    const persisted =
      persistedBySource.find((p) => p.sourceId === meta.id)?._count ?? 0;
    const active = num(activeBySource, meta.id);
    const unique = num(uniqueBySource, meta.id);
    const india = num(indiaBySource, meta.id);
    const last = lastSuccess.find((l) => l.sourceId === meta.id)?.at ?? null;
    const implemented = IMPLEMENTED.has(meta.id);

    /**
     * Integration status, from evidence rather than intent.
     *
     * "Registered" is not "integrated". A connector that exists but has
     * never returned a listing is reported as such, because the whole
     * point of this table is to stop a source counting as working when
     * it has produced nothing.
     */
    const status = !implemented
      ? "NOT IMPLEMENTED"
      : persisted > 0
        ? "LIVE"
        : boards > 0
          ? "IMPLEMENTED, NO DATA"
          : "IMPLEMENTED, NO BOARDS";

    return {
      id: meta.id,
      status,
      boards,
      persisted,
      active,
      unique,
      india,
      lastSuccess: last ? last.toISOString() : null,
      limitation: meta.accessRequirement ?? null,
    };
  });

  /* ---------------------- C. data quality ---------------------------- */

  const [total, active, closed, expired, companies, boardCount] =
    await Promise.all([
      db.opportunity.count(),
      db.opportunity.count({
        where: { lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] as never } },
      }),
      db.opportunity.count({ where: { lifecycle: "CLOSED" as never } }),
      db.opportunity.count({ where: { lifecycle: "EXPIRED" as never } }),
      db.company.count(),
      db.sourceBoard.count(),
    ]);

  const multiSourced = await db.$queryRawUnsafe<{ n: bigint }[]>(`
    SELECT count(*)::bigint AS n FROM (
      SELECT "opportunityId" FROM "OpportunitySource"
      GROUP BY "opportunityId" HAVING count(*) > 1
    ) t
  `);

  const sourceRows = await db.opportunitySource.count();

  const quality = await db.$queryRawUnsafe<
    Record<string, bigint>[]
  >(`
    SELECT
      count(*) FILTER (WHERE o.country IS NOT NULL)::bigint AS with_country,
      count(*) FILTER (WHERE o.country = 'India')::bigint AS india,
      count(*) FILTER (WHERE o."descriptionText" IS NULL
                          OR length(o."descriptionText") < 50)::bigint AS thin_description,
      count(*) FILTER (WHERE o."postedAt" IS NULL)::bigint AS no_posted_at,
      count(*) FILTER (WHERE o.deadline IS NULL)::bigint AS no_deadline,
      count(*) FILTER (WHERE o.location IS NULL)::bigint AS no_location,
      count(*) FILTER (WHERE o."salaryMin" IS NULL
                          AND o."salaryRaw" IS NULL)::bigint AS no_pay,
      count(*) FILTER (WHERE o."applicationUrl" IS NULL
                          OR o."applicationUrl" = '')::bigint AS no_apply_url
    FROM "Opportunity" o
    WHERE o.lifecycle::text IN ${VISIBLE}
  `);

  const links = await db.opportunity.groupBy({
    by: ["linkStatus"],
    where: { lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] as never } },
    _count: true,
  });

  const stale = await db.$queryRawUnsafe<{ n: bigint }[]>(`
    SELECT count(*)::bigint AS n FROM "Opportunity"
    WHERE lifecycle::text IN ${VISIBLE}
      AND "lastSeenAt" < now() - interval '7 days'
  `);

  const [intelligence, pendingExtraction] = await Promise.all([
    db.jobIntelligence.count(),
    db.$queryRawUnsafe<{ n: bigint }[]>(`
      SELECT count(*)::bigint AS n
      FROM "Opportunity" o
      LEFT JOIN "JobIntelligence" ji ON ji."opportunityId" = o.id
      WHERE o.lifecycle::text IN ${VISIBLE} AND ji.id IS NULL
    `),
  ]);

  const q = quality[0];
  const n = (v: bigint | undefined) => Number(v ?? 0);

  const data = {
    generatedAt: new Date().toISOString(),
    environment: process.env.DATABASE_URL?.includes("supabase")
      ? "hosted Postgres (Supabase)"
      : "local Postgres",
    catalog: {
      total,
      active,
      closed,
      expired,
      companies,
      boards: boardCount,
      sourceRows,
      multiSourced: n(multiSourced[0]?.n),
    },
    quality: {
      withCountry: n(q?.with_country),
      india: n(q?.india),
      thinDescription: n(q?.thin_description),
      noPostedAt: n(q?.no_posted_at),
      noDeadline: n(q?.no_deadline),
      noLocation: n(q?.no_location),
      noPay: n(q?.no_pay),
      noApplyUrl: n(q?.no_apply_url),
      staleOverSevenDays: n(stale[0]?.n),
    },
    links: Object.fromEntries(
      links.map((l) => [l.linkStatus, l._count as unknown as number]),
    ),
    intelligence: {
      extracted: intelligence,
      activeWithout: n(pendingExtraction[0]?.n),
    },
    sources,
  };

  if (json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  /* ------------------------------ render ------------------------------ */

  console.log(`\nJ*B Finder — data report`);
  console.log(`Generated ${data.generatedAt}`);
  console.log(`Environment: ${data.environment}\n`);

  console.log("B. SOURCE COVERAGE\n");
  console.log(
    "  " +
      pad("source", 17) +
      pad("status", 23) +
      rpad("boards", 7) +
      rpad("rows", 8) +
      rpad("active", 8) +
      rpad("unique", 8) +
      rpad("india", 7) +
      "  last success",
  );
  for (const s of data.sources) {
    console.log(
      "  " +
        pad(s.id, 17) +
        pad(s.status, 23) +
        rpad(s.boards, 7) +
        rpad(s.persisted, 8) +
        rpad(s.active, 8) +
        rpad(s.unique, 8) +
        rpad(s.india, 7) +
        "  " +
        (s.lastSuccess?.slice(0, 16).replace("T", " ") ?? "never"),
    );
  }

  console.log("\n  Access limitations\n");
  for (const s of data.sources.filter((x) => x.limitation)) {
    console.log(`    ${pad(s.id, 17)} ${s.limitation}`);
  }

  console.log("\n\nC. DATA QUALITY\n");
  const c = data.catalog;
  console.log(`  Total records                ${c.total}`);
  console.log(`  Unique active opportunities  ${c.active}`);
  console.log(`  Closed / expired             ${c.closed} / ${c.expired}`);
  console.log(`  Companies / boards           ${c.companies} / ${c.boards}`);
  console.log(
    `  Source rows                  ${c.sourceRows} ` +
      `(${c.multiSourced} listings seen in more than one source — deduplicated, provenance kept)`,
  );

  const Q = data.quality;
  console.log(`\n  Field coverage, of ${c.active} active:\n`);
  const field = (label: string, missing: number) =>
    console.log(
      `    ${pad(label, 28)} ${rpad(c.active - missing, 6)} present  ` +
        `${rpad(missing, 6)} unknown  (${pct(c.active - missing, c.active)})`,
    );
  field("country", c.active - Q.withCountry);
  field("location", Q.noLocation);
  field("posted date", Q.noPostedAt);
  field("deadline", Q.noDeadline);
  field("disclosed pay", Q.noPay);
  field("usable description", Q.thinDescription);
  field("application URL", Q.noApplyUrl);

  console.log(`\n    ${pad("India listings", 28)} ${Q.india}`);
  console.log(
    `    ${pad("not seen in 7+ days", 28)} ${Q.staleOverSevenDays}`,
  );

  console.log(`\n  Application link verification, of ${c.active} active:\n`);
  for (const [status, count] of Object.entries(data.links).sort(
    (a, b) => (b[1] as number) - (a[1] as number),
  )) {
    console.log(
      `    ${pad(status, 14)} ${rpad(count as number, 6)}  ${pct(count as number, c.active)}`,
    );
  }

  const I = data.intelligence;
  console.log(`\n  Extraction\n`);
  console.log(`    ${pad("listings extracted", 28)} ${I.extracted}`);
  console.log(
    `    ${pad("active without intelligence", 28)} ${I.activeWithout}  ` +
      `(${pct(c.active - I.activeWithout, c.active)} covered)`,
  );
  console.log("");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
