/**
 * What can be reclaimed, measured rather than estimated.
 *
 *     npm run db:retention                      # dry run — the default
 *     npm run db:retention -- --days 7          # audit retention window
 *     npm run db:retention -- --only raw-payload,description-html
 *     npm run db:retention -- --execute --i-am-sure
 *
 * ## The shape of the problem
 *
 * `db:storage` separates physical, live and reclaimable. VACUUM FULL
 * recovers the reclaimable part — about 130 MB — and that still leaves
 * the database above the 500 MB free-tier allowance. The rest has to
 * come out of live data, which is why every operation below states what
 * it costs as well as what it saves.
 *
 * ## The rules this obeys
 *
 *  - No opportunity row is deleted. Not one, at any age, for any reason.
 *  - No user data is touched: saved, applied, votes, views, dismissals.
 *  - Nothing runs without `--execute --i-am-sure`, typed by a person.
 *  - Every operation reports whether re-ingestion can rebuild it.
 *
 * ## What is deliberately not offered
 *
 *  - `Opportunity.descriptionText` — rendered on the detail page, and the
 *    source of the generated `searchVector`. Removing it would empty
 *    search as a side effect.
 *  - `Opportunity_searchVector_idx` — 34.8 MB at zero scans, and the
 *    index `catalog/search.ts` matches on. The zero is absence of
 *    traffic, not redundancy.
 *  - Any index whose only evidence against it is a low scan count.
 */
import "dotenv/config";

import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  statement_timeout: 600_000,
});

const argv = process.argv.slice(2);
const execute = argv.includes("--execute");
const confirmed = argv.includes("--i-am-sure");

function flagNum(name: string, fallback: number): number {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = Number(argv[i + 1]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function flagList(name: string): string[] | null {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return null;
  return (argv[i + 1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const DAYS = flagNum("days", 7);
const ONLY = flagList("only");
const FREE_TIER_BYTES = 500 * 1024 * 1024;

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface Operation {
  key: string;
  title: string;
  target: string;
  /** What it is and why it is safe to lose. */
  rationale: string;
  rows: number;
  bytes: number;
  reversible: "re-ingest" | "derive" | "no";
  reversibleNote: string;
  userImpact: string;
  /** True when application code must change before this is applied. */
  needsCodeChange: boolean;
  /** Default-recommended set. */
  recommended: boolean;
  apply: () => Promise<number>;
}

async function scalar(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ v: string }>(sql, params);
  return Number(rows[0]?.v ?? 0);
}

async function pair(
  sql: string,
  params: unknown[] = [],
): Promise<{ rows: number; bytes: number }> {
  const { rows } = await pool.query<{ n: string; b: string }>(sql, params);
  return { rows: Number(rows[0]?.n ?? 0), bytes: Number(rows[0]?.b ?? 0) };
}

async function build(cutoff: Date): Promise<Operation[]> {
  const ops: Operation[] = [];

  /* ------------------------------------------------------------------ */
  /* 1. OpportunitySource.rawPayload — the largest single item           */
  /* ------------------------------------------------------------------ */
  {
    const m = await pair(
      `select count(*)::text as n,
              coalesce(sum(pg_column_size("rawPayload")), 0)::text as b
         from "OpportunitySource"
        where "rawPayload"->>'prunedAt' is null`,
    );

    ops.push({
      key: "raw-payload",
      title: "Clear stored connector payloads",
      target: "OpportunitySource.rawPayload (jsonb)",
      rationale:
        "The verbatim response from each connector. The Prisma store writes it in two places and reads it in none — the only readers anywhere are two verify assertions that it is non-null. Replaced with {prunedAt: <date>} so the row records that it was pruned rather than pretending an empty payload arrived, and so the NOT NULL constraint holds.",
      rows: m.rows,
      bytes: m.bytes,
      reversible: "re-ingest",
      reversibleNote:
        "The next sync of that board rewrites it in full. externalId and externalUrl — the identifiers deduplication and provenance actually use — are separate columns and are not touched.",
      userImpact: "none",
      needsCodeChange: false,
      recommended: true,
      apply: async () => {
        const { rowCount } = await pool.query(
          `update "OpportunitySource"
              set "rawPayload" = jsonb_build_object('prunedAt', now()::text)
            where "rawPayload"->>'prunedAt' is null`,
        );
        return rowCount ?? 0;
      },
    });
  }

  /* ------------------------------------------------------------------ */
  /* 2. Opportunity.descriptionHtml                                      */
  /* ------------------------------------------------------------------ */
  /*
   * Split in two so the cautious half can be approved on its own. The
   * column is selected by getById/getBySlug, serialised as
   * `description.html`, and never rendered: the detail component reads
   * `description.text`, and nothing calls dangerouslySetInnerHTML on it.
   * It is also not an input to `searchVector`, which is generated from
   * title, skills, location and descriptionText only — so dropping it
   * cannot affect search.
   */
  for (const [key, closedOnly] of [
    ["description-html-closed", true],
    ["description-html-live", false],
  ] as const) {
    const where = closedOnly
      ? `lifecycle in ('CLOSED','EXPIRED')`
      : `lifecycle not in ('CLOSED','EXPIRED')`;

    const m = await pair(
      `select count(*)::text as n,
              coalesce(sum(pg_column_size("descriptionHtml")), 0)::text as b
         from "Opportunity"
        where ${where}
          and "descriptionHtml" is not null
          and "descriptionText" is not null`,
    );

    ops.push({
      key,
      title: closedOnly
        ? "Clear source HTML on closed and expired listings"
        : "Clear source HTML on live listings",
      target: "Opportunity.descriptionHtml (text)",
      rationale: closedOnly
        ? "Nobody can apply to these. descriptionText is retained for every row, so the detail page, search and the API all behave identically."
        : "Nothing in the app renders HTML descriptions. This is the same operation as above applied to listings that are still open, so it is listed separately: it is the half to decline if rich descriptions are ever to be rendered.",
      rows: m.rows,
      bytes: m.bytes,
      reversible: closedOnly ? "no" : "re-ingest",
      reversibleNote: closedOnly
        ? "Re-ingesting does not restore a closed listing, because the source no longer lists it. descriptionText survives."
        : "The next sync of a live listing rewrites it.",
      userImpact:
        "none today — `description.html` becomes null in the API response, and no component reads it",
      needsCodeChange: false,
      recommended: closedOnly,
      apply: async () => {
        const { rowCount } = await pool.query(
          `update "Opportunity" set "descriptionHtml" = null
            where ${where}
              and "descriptionHtml" is not null
              and "descriptionText" is not null`,
        );
        return rowCount ?? 0;
      },
    });
  }

  /* ------------------------------------------------------------------ */
  /* 3. JobIntelligence.sourceDescription — a near-exact duplicate       */
  /* ------------------------------------------------------------------ */
  {
    const m = await pair(
      `select count(*)::text as n,
              coalesce(sum(pg_column_size(j."sourceDescription")), 0)::text as b
         from "JobIntelligence" j
         join "Opportunity" o on o.id = j."opportunityId"
        where j."sourceDescription" is not null
          and j."sourceDescription" = o."descriptionText"`,
    );

    ops.push({
      key: "source-description",
      title: "Clear the duplicated description snapshot",
      target: "JobIntelligence.sourceDescription (text)",
      rationale:
        "Byte-identical to Opportunity.descriptionText in 99.3% of rows — only the identical ones are offered here, so a genuinely divergent snapshot is left alone. Idempotency does not depend on it: pipeline.ts hashes its own input and compares against the stored descriptionHash.",
      rows: m.rows,
      bytes: m.bytes,
      reversible: "derive",
      reversibleNote:
        "Recoverable by copying Opportunity.descriptionText back, which is what it is a copy of.",
      userImpact:
        "the API field `sourceDescription` becomes null; enhance.ts reads it as the LLM input and would need to fall back to the opportunity's text",
      needsCodeChange: true,
      recommended: false,
      apply: async () => {
        const { rowCount } = await pool.query(
          `update "JobIntelligence" j
              set "sourceDescription" = null
             from "Opportunity" o
            where o.id = j."opportunityId"
              and j."sourceDescription" is not null
              and j."sourceDescription" = o."descriptionText"`,
        );
        return rowCount ?? 0;
      },
    });
  }

  /* ------------------------------------------------------------------ */
  /* 4-5. Audit records past their useful life                           */
  /* ------------------------------------------------------------------ */
  {
    const m = await pair(
      `select count(*)::text as n, coalesce(sum(pg_column_size(h.*)), 0)::text as b
         from "ExtractionHistory" h
        where h."createdAt" < $1
          and h.id <> (
            select h2.id from "ExtractionHistory" h2
             where h2."opportunityId" = h."opportunityId"
             order by h2."createdAt" desc limit 1
          )`,
      [cutoff],
    );

    ops.push({
      key: "extraction-history",
      title: `Trim extraction audit rows older than ${DAYS} days`,
      target: "ExtractionHistory",
      rationale:
        "One row per extraction attempt per listing, including every skipped-unchanged pass the sweep writes. The newest row per listing is always kept, so 'when was this last extracted' stays answerable.",
      rows: m.rows,
      bytes: m.bytes,
      reversible: "no",
      reversibleNote: "An audit trail, not product data. Cannot be rebuilt.",
      userImpact: "none",
      needsCodeChange: false,
      recommended: true,
      apply: async () => {
        const { rowCount } = await pool.query(
          `delete from "ExtractionHistory" h
            where h."createdAt" < $1
              and h.id <> (
                select h2.id from "ExtractionHistory" h2
                 where h2."opportunityId" = h."opportunityId"
                 order by h2."createdAt" desc limit 1
              )`,
          [cutoff],
        );
        return rowCount ?? 0;
      },
    });
  }

  {
    const m = await pair(
      `select count(*)::text as n, coalesce(sum(pg_column_size(s.*)), 0)::text as b
         from "SyncLogEntry" s where s."createdAt" < $1`,
      [cutoff],
    );

    ops.push({
      key: "sync-logs",
      title: `Trim sync debug lines older than ${DAYS} days`,
      target: "SyncLogEntry",
      rationale:
        "Per-board debug output from completed runs. SyncRun keeps the totals.",
      rows: m.rows,
      bytes: m.bytes,
      reversible: "no",
      reversibleNote: "Debug logs.",
      userImpact: "none",
      needsCodeChange: false,
      recommended: true,
      apply: async () => {
        const { rowCount } = await pool.query(
          `delete from "SyncLogEntry" where "createdAt" < $1`,
          [cutoff],
        );
        return rowCount ?? 0;
      },
    });
  }

  return ops;
}

/* ------------------------------------------------------------------ */

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }

  const cutoff = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);
  const physical = await scalar(
    "select pg_database_size(current_database())::text as v",
  );

  /* Reclaimable bloat, if pgstattuple is available. */
  let bloat = 0;
  let bloatKnown = false;
  try {
    /*
     * Both the main heap and its TOAST relation.
     *
     * An earlier version scanned only `public` tables and reported 26 MB
     * where the true figure is over 130. The missing space was in the
     * TOAST relations — which live in `pg_toast`, not `public`, and hold
     * most of this database: Opportunity keeps 88% of its bytes there.
     * Bloat in a table whose rows are mostly a pointer is almost all in
     * the part that query excluded.
     */
    const { rows } = await pool.query<{ b: string }>(`
      with rels as (
        select c.oid as oid
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r'
           and pg_total_relation_size(c.oid) > 1024 * 1024
        union all
        select c.reltoastrelid
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r'
           and c.reltoastrelid <> 0
           and pg_total_relation_size(c.oid) > 1024 * 1024
      )
      select coalesce(sum(s.dead_tuple_len + s.free_space), 0)::text as b
        from rels
        cross join lateral pgstattuple(rels.oid) s
    `);
    bloat = Number(rows[0]?.b ?? 0);
    bloatKnown = true;
  } catch {
    /* pgstattuple absent; reported as unknown rather than guessed. */
  }

  console.log("=".repeat(80));
  console.log("RETENTION PLAN");
  console.log("=".repeat(80));
  console.log(`  physical now        ${mb(physical)}`);
  console.log(`  free-tier allowance ${mb(FREE_TIER_BYTES)}`);
  console.log(
    `  over by             ${mb(Math.max(0, physical - FREE_TIER_BYTES))}`,
  );
  console.log(`  retention window    ${DAYS} days (cutoff ${cutoff.toISOString().slice(0, 10)})`);
  console.log(
    `  mode                ${execute ? "EXECUTE" : "dry run — nothing will be written"}\n`,
  );

  const all = await build(cutoff);
  const selected = ONLY ? all.filter((o) => ONLY.includes(o.key)) : all;

  if (ONLY) {
    const unknown = ONLY.filter((k) => !all.some((o) => o.key === k));
    if (unknown.length) {
      console.log(`  Unknown operation(s): ${unknown.join(", ")}`);
      console.log(`  Available: ${all.map((o) => o.key).join(", ")}\n`);
      process.exit(1);
    }
  }

  for (const op of all) {
    const chosen = selected.includes(op);
    console.log("-".repeat(80));
    console.log(
      `  [${op.key}]${op.recommended ? "  RECOMMENDED" : ""}${op.needsCodeChange ? "  NEEDS CODE CHANGE FIRST" : ""}`,
    );
    console.log(`  ${op.title}`);
    console.log(`    target        ${op.target}`);
    console.log(`    rows          ${op.rows.toLocaleString()}`);
    console.log(`    reclaims      ${mb(op.bytes)}`);
    console.log(
      `    reversible    ${op.reversible === "re-ingest" ? "yes, by re-ingestion" : op.reversible === "derive" ? "yes, derivable from another column" : "no"}`,
    );
    console.log(`                  ${op.reversibleNote}`);
    console.log(`    user impact   ${op.userImpact}`);
    console.log(`    why safe      ${op.rationale}`);
    if (ONLY) console.log(`    selected      ${chosen ? "YES" : "no"}`);
  }

  /* ------------------------------------------------------------------ */
  /* User data, always reported, never touched                           */
  /* ------------------------------------------------------------------ */

  console.log("-".repeat(80));
  console.log("  User data — untouched by every operation above");
  const refs: [string, string][] = [
    ["saved opportunities", `select count(*)::text as v from "SavedOpportunity"`],
    ["applications", `select count(*)::text as v from "Application"`],
    ["application history", `select count(*)::text as v from "Application"`],
    ["votes", `select count(*)::text as v from "OpportunityVote"`],
    ["views", `select count(*)::text as v from "OpportunityView"`],
    ["dismissed", `select count(*)::text as v from "DismissedOpportunity"`],
    ["alerts", `select count(*)::text as v from "Alert"`],
  ];
  for (const [label, sql] of refs) {
    try {
      console.log(
        `    ${label.padEnd(24)} ${(await scalar(sql)).toLocaleString()} row(s)`,
      );
    } catch {
      console.log(`    ${label.padEnd(24)} (table not present)`);
    }
  }

  const opportunities = await scalar(
    `select count(*)::text as v from "Opportunity"`,
  );
  console.log(
    `    ${"opportunities".padEnd(24)} ${opportunities.toLocaleString()} row(s) — none deleted by any operation here`,
  );

  /* ------------------------------------------------------------------ */
  /* Projection                                                          */
  /* ------------------------------------------------------------------ */

  const recommended = all.filter((o) => o.recommended);
  const sum = (list: Operation[]) => list.reduce((s, o) => s + o.bytes, 0);

  console.log("=".repeat(80));
  console.log("  PROJECTION");
  console.log("=".repeat(80));

  const scenarios: [string, number][] = [
    ["VACUUM FULL only (no data removed)", bloat],
    ["recommended operations only", sum(recommended)],
    ["recommended + VACUUM FULL", sum(recommended) + bloat],
    ["every operation + VACUUM FULL", sum(all) + bloat],
  ];

  if (ONLY) {
    scenarios.push([
      `selected (${ONLY.join(", ")}) + VACUUM FULL`,
      sum(selected) + bloat,
    ]);
  }

  for (const [label, freed] of scenarios) {
    const after = physical - freed;
    const verdict =
      after <= FREE_TIER_BYTES * 0.9
        ? "UNDER, with margin"
        : after <= FREE_TIER_BYTES
          ? "under, but no margin"
          : `OVER by ${mb(after - FREE_TIER_BYTES)}`;
    console.log(
      `  ${label.padEnd(40)} frees ${mb(freed).padStart(9)} → ${mb(after).padStart(9)}   ${verdict}`,
    );
  }

  if (!bloatKnown) {
    console.log(
      "\n  Bloat could not be measured — pgstattuple is not installed, so the\n" +
        "  VACUUM FULL lines above assume zero. Install it for real numbers:\n" +
        "    CREATE EXTENSION pgstattuple;",
    );
  }

  console.log(
    "\n  VACUUM FULL rewrites a table under an ACCESS EXCLUSIVE lock and needs\n" +
      "  free disk equal to the table. Run it per table, off peak. Removing rows\n" +
      "  without it frees space for reuse but does NOT shrink the file Supabase\n" +
      "  measures — so the data operations and the vacuum are one plan, not two.",
  );

  /* ------------------------------------------------------------------ */

  if (!execute) {
    console.log(`\n${"=".repeat(80)}`);
    console.log("  Dry run. Nothing was written.");
    console.log(
      "  To apply the recommended set:\n" +
        "    npm run db:retention -- --execute --i-am-sure\n" +
        "  To apply a subset:\n" +
        "    npm run db:retention -- --only raw-payload --execute --i-am-sure\n",
    );
    console.log(
      "  Supabase Free includes no automatic backups. Take one first:\n" +
        "    pg_dump --no-owner --format=custom \"$DATABASE_URL\" > backup.dump",
    );
    console.log("=".repeat(80));
    await pool.end();
    return;
  }

  if (!confirmed) {
    console.log("\n--execute also requires --i-am-sure. Nothing was written.");
    await pool.end();
    process.exit(1);
  }

  const toRun = ONLY ? selected : recommended;
  const blocked = toRun.filter((o) => o.needsCodeChange);
  if (blocked.length > 0) {
    console.log(
      `\nRefusing to run: ${blocked.map((o) => o.key).join(", ")} needs an ` +
        "application change first, or the feature that reads the column breaks.",
    );
    await pool.end();
    process.exit(1);
  }

  console.log(`\nApplying ${toRun.length} operation(s)...`);
  for (const op of toRun) {
    const affected = await op.apply();
    console.log(`  ${op.key.padEnd(26)} ${affected.toLocaleString()} row(s)`);
  }

  console.log(
    "\nRows updated. The space is now free for reuse but still allocated.\n" +
      "To return it to Supabase, rewrite the affected tables:\n" +
      '  VACUUM (FULL, ANALYZE) "OpportunitySource";\n' +
      '  VACUUM (FULL, ANALYZE) "Opportunity";\n' +
      '  VACUUM (FULL, ANALYZE) "ExtractionHistory";\n' +
      "Then re-run: npm run db:storage",
  );

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
