/**
 * Where the database's bytes actually are.
 *
 *     npm run db:storage
 *
 * ## Three different numbers, routinely confused
 *
 *   physical     what Supabase bills: pg_database_size. Includes dead
 *                tuples and free space inside already-allocated pages.
 *   live         the bytes real rows occupy. What you would still have
 *                after a perfect VACUUM FULL.
 *   reclaimable  physical minus live: dead tuples plus free space.
 *                Recoverable with no data loss, by rewriting the table.
 *
 * "The database is 970 MB" is three claims in a trench coat. Deleting
 * rows attacks `live`; VACUUM FULL attacks `reclaimable`; and the two
 * need completely different approvals, so the report separates them.
 *
 * Measurement is `pgstattuple`, which reads every page rather than
 * estimating from the statistics collector. That matters here: the
 * planner's `n_dead_tup` said Opportunity's TOAST was 9% dead, while the
 * gap between its stored values and its physical size was 52%. The
 * difference is free space autovacuum had already reclaimed for reuse
 * but not returned to the filesystem — invisible to `pg_stat_user_tables`
 * and the single largest recoverable item in this database.
 *
 * Read-only. Writes nothing, deletes nothing.
 */
import "dotenv/config";

import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  statement_timeout: 600_000,
});

/** Supabase Free. Verified against supabase.com/pricing. */
const FREE_TIER_MB = 500;

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

interface RelStat {
  label: string;
  physical: number;
  live: number;
  dead: number;
  free: number;
}

async function statOf(pool: Pool, label: string, rel: string): Promise<RelStat | null> {
  try {
    const { rows } = await pool.query<{
      table_len: string;
      tuple_len: string;
      dead_tuple_len: string;
      free_space: string;
    }>(
      `select table_len, tuple_len, dead_tuple_len, free_space from pgstattuple($1)`,
      [rel],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      label,
      physical: Number(r.table_len),
      live: Number(r.tuple_len),
      dead: Number(r.dead_tuple_len),
      free: Number(r.free_space),
    };
  } catch {
    return null;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }

  const { rows: dbRows } = await pool.query<{ bytes: string; name: string }>(
    "select pg_database_size(current_database())::text as bytes, current_database() as name",
  );
  const total = Number(dbRows[0]?.bytes ?? 0);

  console.log("=".repeat(80));
  console.log(`DATABASE STORAGE — ${dbRows[0]?.name}`);
  console.log("=".repeat(80));
  console.log(`  physical (what Supabase bills): ${mb(total)}`);
  console.log(
    `  free-tier allowance:            ${FREE_TIER_MB}.0 MB  ` +
      `(${((total / (FREE_TIER_MB * 1024 * 1024)) * 100).toFixed(0)}% used)\n`,
  );

  /* ------------------------------------------------------------------ */
  /* Per table                                                           */
  /* ------------------------------------------------------------------ */

  const { rows: tables } = await pool.query<{
    tbl: string;
    main: string;
    toast: string | null;
    idx: string;
    total: string;
  }>(`
    select c.relname as tbl,
           c.oid::regclass::text as main,
           case when c.reltoastrelid <> 0 then ('pg_toast.' || t.relname) end as toast,
           pg_indexes_size(c.oid)::text as idx,
           pg_total_relation_size(c.oid)::text as total
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      left join pg_class t on t.oid = c.reltoastrelid
     where n.nspname = 'public' and c.relkind = 'r'
       and pg_total_relation_size(c.oid) > 1024 * 1024
     order by pg_total_relation_size(c.oid) desc
  `);

  const hasPgstattuple =
    (await statOf(pool, "probe", tables[0]?.main ?? "pg_class")) !== null;

  if (!hasPgstattuple) {
    console.log(
      "  pgstattuple is not installed, so live/reclaimable cannot be measured.\n" +
        "  Install it with:  CREATE EXTENSION pgstattuple;\n" +
        "  Falling back to physical sizes only.\n",
    );
  }

  console.log(
    "  table".padEnd(26) +
      "physical".padStart(11) +
      "live".padStart(11) +
      "reclaim".padStart(11) +
      "indexes".padStart(11) +
      "  heap+toast",
  );
  console.log("  " + "-".repeat(76));

  let livePhysical = 0;
  let liveData = 0;
  let reclaimable = 0;
  let indexTotal = 0;

  for (const t of tables) {
    const parts: RelStat[] = [];
    if (hasPgstattuple) {
      const heap = await statOf(pool, "heap", t.main);
      if (heap) parts.push(heap);
      if (t.toast) {
        const toast = await statOf(pool, "toast", t.toast);
        if (toast) parts.push(toast);
      }
    }

    const physical = parts.reduce((s, p) => s + p.physical, 0);
    const live = parts.reduce((s, p) => s + p.live, 0);
    const reclaim = parts.reduce((s, p) => s + p.dead + p.free, 0);
    const idx = Number(t.idx);

    livePhysical += physical;
    liveData += live;
    reclaimable += reclaim;
    indexTotal += idx;

    const toastShare = parts.find((p) => p.label === "toast");
    console.log(
      `  ${t.tbl}`.padEnd(26) +
        mb(physical).padStart(11) +
        mb(live).padStart(11) +
        mb(reclaim).padStart(11) +
        mb(idx).padStart(11) +
        (toastShare && toastShare.physical > 0
          ? `  ${((toastShare.physical / physical) * 100).toFixed(0)}% in TOAST`
          : ""),
    );
  }

  console.log("  " + "-".repeat(76));
  console.log(
    "  totals".padEnd(26) +
      mb(livePhysical).padStart(11) +
      mb(liveData).padStart(11) +
      mb(reclaimable).padStart(11) +
      mb(indexTotal).padStart(11),
  );

  /* ------------------------------------------------------------------ */
  /* Per column                                                          */
  /* ------------------------------------------------------------------ */
  /*
   * Only the tables with a TOAST relation worth looking at. The sum of a
   * table's stored column sizes is deliberately NOT expected to match
   * its live size: TOAST adds a tuple header and chunk bookkeeping per
   * ~2 KB chunk, so a heavily toasted table reads larger than its
   * columns do. The ranking is what matters.
   */
  console.log(`\n  Largest columns`);
  console.log("  " + "-".repeat(76));

  const measured: { label: string; bytes: number; type: string }[] = [];

  for (const t of tables.slice(0, 8)) {
    const { rows: cols } = await pool.query<{ attname: string; typ: string }>(
      `select a.attname, format_type(a.atttypid, a.atttypmod) as typ
         from pg_attribute a
         join pg_class c on c.oid = a.attrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = $1
          and a.attnum > 0 and not a.attisdropped
          and a.attstorage in ('x', 'e', 'm')
        order by a.attnum`,
      [t.tbl],
    );
    if (cols.length === 0) continue;

    // Aliased per column: without this every `coalesce(...)` comes back
    // under the same key and the result collapses to one value.
    const expr = cols
      .map((c, i) => `coalesce(sum(pg_column_size("${c.attname}")), 0) as c${i}`)
      .join(", ");
    const { rows } = await pool.query(`select ${expr} from "${t.tbl}"`);
    const row = rows[0] as Record<string, unknown>;

    cols.forEach((c, i) => {
      const bytes = Number(row[`c${i}`] ?? 0);
      if (bytes > 1024 * 1024) {
        measured.push({ label: `${t.tbl}.${c.attname}`, bytes, type: c.typ });
      }
    });
  }

  measured.sort((a, b) => b.bytes - a.bytes);
  for (const m of measured.slice(0, 14)) {
    console.log(
      `  ${m.label}`.padEnd(46) + mb(m.bytes).padStart(11) + `  ${m.type}`,
    );
  }

  /* ------------------------------------------------------------------ */
  /* Indexes                                                             */
  /* ------------------------------------------------------------------ */

  const { rows: idxRows } = await pool.query<{
    idx: string;
    tbl: string;
    bytes: string;
    scans: string | null;
  }>(`
    select i.relname as idx, t.relname as tbl,
           pg_relation_size(i.oid)::text as bytes,
           s.idx_scan::text as scans
      from pg_class i
      join pg_index x on x.indexrelid = i.oid
      join pg_class t on t.oid = x.indrelid
      join pg_namespace n on n.oid = i.relnamespace
      left join pg_stat_user_indexes s on s.indexrelid = i.oid
     where n.nspname = 'public' and pg_relation_size(i.oid) > 2 * 1024 * 1024
     order by pg_relation_size(i.oid) desc
     limit 12
  `);

  console.log(`\n  Largest indexes`);
  console.log("  " + "-".repeat(76));
  for (const r of idxRows) {
    console.log(
      `  ${r.idx}`.slice(0, 46).padEnd(46) +
        mb(Number(r.bytes)).padStart(11) +
        `  ${Number(r.scans ?? 0).toLocaleString()} scans`,
    );
  }
  console.log(
    "\n  A zero scan count is not evidence of redundancy. It usually means\n" +
      "  the feature has had no traffic yet — Opportunity_searchVector_idx\n" +
      "  reads zero and is the index full-text search runs on.",
  );

  /* ------------------------------------------------------------------ */

  console.log(`\n${"=".repeat(80)}`);
  console.log(`  physical    ${mb(total)}`);
  if (hasPgstattuple) {
    console.log(
      `  live        ${mb(liveData + indexTotal)}   (rows ${mb(liveData)} + indexes ${mb(indexTotal)})`,
    );
    console.log(
      `  reclaimable ${mb(reclaimable)}   dead tuples and free space, recoverable by VACUUM FULL`,
    );
    console.log(
      `\n  Even after reclaiming all of it: ~${mb(total - reclaimable)}, ` +
        `against a ${FREE_TIER_MB} MB allowance.`,
    );
    console.log(
      "  Run `npm run db:retention` for what can be removed from `live`.",
    );
  }
  console.log("=".repeat(80));

  await pool.end();
}

main().catch(async (error) => {
  console.error(error);
  await pool.end();
  process.exit(1);
});
