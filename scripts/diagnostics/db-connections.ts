/**
 * Who is holding a session on the pooler, right now.
 *
 *     npm run db:connections
 *
 * Opens exactly one connection of its own — the point is to measure the
 * budget, not to spend it.
 */
import "dotenv/config";

import { Pool } from "pg";

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 15_000,
  });

  try {
    const { rows } = await pool.query<{
      state: string | null;
      application_name: string | null;
      client_addr: string | null;
      count: string;
      oldest: string | null;
    }>(`
      select state,
             application_name,
             host(client_addr) as client_addr,
             count(*)::text as count,
             to_char(min(backend_start), 'YYYY-MM-DD HH24:MI:SS') as oldest
        from pg_stat_activity
       where datname = current_database()
       group by state, application_name, host(client_addr)
       order by count(*) desc
    `);

    let total = 0;
    console.log("  state            application        client           n   oldest backend");
    for (const r of rows) {
      total += Number(r.count);
      console.log(
        `  ${(r.state ?? "-").padEnd(16)} ${(r.application_name || "-").slice(0, 18).padEnd(18)} ` +
          `${(r.client_addr ?? "-").padEnd(16)} ${r.count.padStart(2)}  ${r.oldest ?? "-"}`,
      );
    }
    console.log(`\n  TOTAL sessions on this database: ${total}`);

    const { rows: idle } = await pool.query<{ n: string }>(
      `select count(*)::text as n from pg_stat_activity
        where datname = current_database() and state = 'idle'
          and state_change < now() - interval '5 minutes'`,
    );
    console.log(`  idle for over 5 minutes:         ${idle[0]?.n ?? "?"}`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(`  CONNECTIVITY FAILED: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
