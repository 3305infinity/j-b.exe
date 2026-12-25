/**
 * Does a standalone process still start and stop its pool cleanly?
 *
 *     DATABASE_URL=postgresql://journey:journey@127.0.0.1:55432/journey \
 *       npx tsx --conditions=react-server scripts/diagnostics/prisma-lifecycle.ts
 *
 * `scripts/worker.ts` closes Postgres on shutdown with
 * `getPrisma().$disconnect()` — a *fresh* call to the factory, not a
 * reference it held on to. The comment above that line explains why it
 * matters: Supabase counts a client until its connection actually ends,
 * so a worker that exits without closing its pool holds slots out of a
 * budget of fifteen until a keepalive notices.
 *
 * That shutdown is only correct if the factory returns the same client
 * the worker has been querying with. Before Gate 11.2 it did not under a
 * production NODE_ENV: the call at shutdown built a brand new client and
 * disconnected that, leaving the real pool open. So this walks the whole
 * lifecycle and counts real connections at each step, in both
 * environments.
 *
 * Point it at a throwaway database. It runs `SELECT 1` and nothing else.
 */
import "dotenv/config";
import pg from "pg";
import { getPrisma } from "@/server/db";

const url = process.env.DATABASE_URL!;
let failures = 0;

function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

/**
 * Connections held by this process, counted from outside it.
 *
 * A separate short-lived connection is used so the count is taken by
 * something that is not itself part of the pool being measured.
 */
async function poolSize(): Promise<number> {
  const probe = new pg.Client({ connectionString: url });
  await probe.connect();
  const { rows } = await probe.query<{ n: string }>(
    `SELECT count(*) AS n FROM pg_stat_activity
      WHERE backend_type = 'client backend'
        AND pid <> pg_backend_pid()
        AND application_name <> 'probe'`,
  );
  await probe.end();
  return Number(rows[0].n);
}

async function main() {
  console.log(`NODE_ENV = ${process.env.NODE_ENV ?? "(unset)"}`);
  console.log("=".repeat(70));

  const before = await poolSize();

  const client = getPrisma();
  await client.$queryRaw`SELECT 1`;
  /*
   * Open several in parallel so the pool grows past one connection.
   * `pg_sleep` is cast to text because it returns `void`, which Prisma
   * refuses to deserialise out of a raw query.
   */
  await Promise.all(
    Array.from(
      { length: 8 },
      () => client.$queryRaw`SELECT pg_sleep(0.15)::text AS slept`,
    ),
  );
  const during = await poolSize();
  check(
    "querying opens a bounded pool",
    during > before && during - before <= 5,
    `${during - before} connection(s), DATABASE_POOL_MAX=${process.env.DATABASE_POOL_MAX ?? 5}`,
  );

  /*
   * The worker's exact shutdown call: the factory again, not a saved
   * reference. If the factory were still building a client per call this
   * would disconnect an empty new pool and leave the one above open.
   */
  const atShutdown = getPrisma();
  check("shutdown resolves to the client that did the work", atShutdown === client);

  await atShutdown.$disconnect();

  // Give the sockets a moment to actually close.
  await new Promise((r) => setTimeout(r, 1500));
  const after = await poolSize();
  check(
    "disconnect actually closed the pool",
    after <= before,
    `${before} before → ${during} during → ${after} after`,
  );

  console.log("=".repeat(70));
  console.log(failures === 0 ? "lifecycle is clean" : `${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("\nprobe failed:", error);
  process.exit(2);
});
