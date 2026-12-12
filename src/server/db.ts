import "server-only";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

/**
 * Prisma client singleton.
 *
 * Prisma 7 takes a driver adapter rather than a URL in the schema, so the
 * connection string is read here. Throwing on a missing DATABASE_URL is
 * deliberate: the app runs fine without a database, and anything that imports
 * this module has explicitly opted into needing one.
 *
 * The global cache keeps Next's dev-mode hot reload from opening a new pool
 * on every edit.
 */
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export function getPrisma(): PrismaClient {
  if (globalForPrisma.prisma) return globalForPrisma.prisma;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. The app runs without a database; only set INGESTION_STORE=prisma once Postgres is configured.",
    );
  }

  /**
   * Bound the pool.
   *
   * Supabase's session pooler allows 15 clients for the whole project, and
   * several processes share it here — the app, the ingestion worker, the
   * extraction worker, and any CLI run. An unbounded pool in any one of
   * them starves the rest: building Discover's shelves opened enough
   * connections at once to fail with EMAXCONNSESSION while the worker held
   * the remainder.
   *
   * Five per process leaves room for three processes inside the cap. Raise
   * DATABASE_POOL_MAX on a deployment with a larger budget.
   */
  const max = Number(process.env.DATABASE_POOL_MAX ?? 5);

  /**
   * Fail fast instead of waiting forever.
   *
   * node-postgres defaults `connectionTimeoutMillis` to 0, which means a
   * request for a connection blocks until one appears — with no upper
   * bound. Against Supabase's pooler that is not a theoretical risk: a
   * whole-catalogue sync logged 58 "Can't reach database server" errors,
   * retried its writes correctly, and then stopped dead for 40 minutes
   * without exiting, without erroring, and while still looking alive to
   * every check that only asks whether the process exists.
   *
   * The retry logic in the pipeline is sound; it just never got a
   * failure to retry. A bounded wait turns an indefinite hang into an
   * ordinary error that the existing retries already know how to handle.
   *
   * `keepAlive` is here for the same reason from the other direction —
   * it stops idle connections being silently dropped by the pooler or
   * anything doing NAT in between.
   */
  const adapter = new PrismaPg({
    connectionString,
    max: Number.isInteger(max) && max > 0 ? max : 5,
    // Give up asking for a connection after this long.
    connectionTimeoutMillis: Number(
      process.env.DATABASE_CONNECT_TIMEOUT_MS ?? 15_000,
    ),
    // Close our own idle connections before the pooler closes them for
    // us, so a query is never handed a socket that is already dead.
    idleTimeoutMillis: Number(process.env.DATABASE_IDLE_TIMEOUT_MS ?? 10_000),
    // A single query that never returns should not stall a sync either.
    statement_timeout: Number(
      process.env.DATABASE_STATEMENT_TIMEOUT_MS ?? 120_000,
    ),
    keepAlive: true,
  });
  const client = new PrismaClient({
    adapter,
    log:
      process.env.NODE_ENV === "development"
        ? ["warn", "error"]
        : ["error"],
  });

  if (process.env.NODE_ENV !== "production") {
    globalForPrisma.prisma = client;
  }

  return client;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}
