/**
 * What happens when the database is not there.
 *
 *     npm run verify:db-interruption
 *
 * The failure this guards against is not an error — it is the absence of
 * one. node-postgres defaults `connectionTimeoutMillis` to 0, which means
 * "wait forever", so a pool that cannot reach its server does not fail; it
 * hangs, and every caller hangs with it. A sync that looked like it had
 * been running for twenty hours was this.
 *
 * So the thing to assert is that a failure arrives, and arrives quickly.
 * Tested against an address that cannot answer rather than by interfering
 * with the real database, so it is safe to run at any time.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { getPrisma } from "../src/server/db";

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

/**
 * A port on loopback with nothing listening: the connection is refused
 * immediately, which is the "server is down" case.
 */
const DEAD = "postgresql://nobody:nothing@127.0.0.1:1/absent";

/**
 * A documentation-range address that silently drops packets, which is the
 * "network partition" case — the one that hangs rather than erroring, and
 * the only one `connectionTimeoutMillis` can save us from.
 */
const BLACKHOLE = "postgresql://nobody:nothing@198.51.100.1:5432/absent";

const CONNECT_TIMEOUT_MS = 4000;

function clientFor(url: string) {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      max: 1,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      idleTimeoutMillis: 1000,
    }),
    log: [],
  });
}

async function timed<T>(fn: () => Promise<T>) {
  const startedAt = Date.now();
  try {
    await fn();
    return { threw: false, ms: Date.now() - startedAt, message: "" };
  } catch (error) {
    return {
      threw: true,
      ms: Date.now() - startedAt,
      message: error instanceof Error ? error.message.split("\n")[0] : String(error),
    };
  }
}

async function main() {
  console.log("Database interruption\n");

  console.log("A server that refuses the connection");
  {
    const client = clientFor(DEAD);
    const result = await timed(() => client.$queryRaw`SELECT 1`);
    check("fails rather than hanging", result.threw, result.message);
    check(
      "fails quickly",
      result.ms < CONNECT_TIMEOUT_MS + 2000,
      `${result.ms}ms`,
    );
    await client.$disconnect().catch(() => undefined);
  }

  console.log("\nA network that swallows the connection");
  {
    const client = clientFor(BLACKHOLE);
    const result = await timed(() => client.$queryRaw`SELECT 1`);
    check(
      "the connect timeout fires instead of waiting forever",
      result.threw,
      result.message,
    );
    check(
      `gives up within the configured ${CONNECT_TIMEOUT_MS}ms (plus slack)`,
      result.ms < CONNECT_TIMEOUT_MS + 4000,
      `${result.ms}ms`,
    );
    await client.$disconnect().catch(() => undefined);
  }

  console.log("\nThe application's own pool");
  {
    /*
     * The configuration is the point here, not the query: a deployment
     * that left the default in place would pass every other test in this
     * repository and still hang in production.
     */
    const configured = Number(process.env.DATABASE_CONNECT_TIMEOUT_MS ?? 15_000);
    check(
      "a connect timeout is configured",
      Number.isFinite(configured) && configured > 0 && configured <= 60_000,
      `${configured}ms`,
    );

    const db = getPrisma();
    const result = await timed(() => db.$queryRaw`SELECT 1`);
    check("the real database answers", !result.threw, result.message || `${result.ms}ms`);
    await db.$disconnect().catch(() => undefined);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main();
