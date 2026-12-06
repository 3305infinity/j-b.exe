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

  const adapter = new PrismaPg({
    connectionString,
    max: Number.isInteger(max) && max > 0 ? max : 5,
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
