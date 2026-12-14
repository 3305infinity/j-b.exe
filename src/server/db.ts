import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { withDbRetry } from "./db-retry";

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
  const base = new PrismaClient({
    adapter,
    log:
      process.env.NODE_ENV === "development"
        ? ["warn", "error"]
        : ["error"],
  });

  const client = withRetries(base);

  if (process.env.NODE_ENV !== "production") {
    globalForPrisma.prisma = client;
  }

  return client;
}

/**
 * Marks the dynamic extent of a transaction so the retry below can stand
 * aside inside one. A plain boolean would be wrong: several requests share
 * this module and run concurrently on the same event loop.
 */
const inTransaction = new AsyncLocalStorage<true>();

/**
 * Retry the connection failures that never ran.
 *
 * Applied to the client rather than at the call sites because there are 39
 * of them, and the ones that failed in practice — Explore's shelves, the
 * counts on the landing page — are exactly the ones nobody would have
 * remembered to wrap. See `db-retry.ts` for why only a connection that was
 * never established is replayed.
 *
 * The extension is invisible to callers: it adds no methods and changes no
 * results, so the extended client keeps the `PrismaClient` type. Exported
 * so `verify:db-retry` can put it over a fake server instead of Supabase.
 */
export function withRetries(base: PrismaClient): PrismaClient {
  const extended = base.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        /*
         * Inside a transaction the retry belongs to the transaction as a
         * whole, not to one statement within it: replaying a single
         * operation of a batch that has already failed would at best run
         * it again with no transaction around it, and at worst repeat a
         * write whose COMMIT status is unknown. The only `$transaction`
         * in this codebase is the array form in `admin/opportunities.ts`,
         * and it fails exactly as it did before this change.
         */
        if (inTransaction.getStore()) return query(args);

        return withDbRetry(() => query(args), {
          name: model ? `${model}.${operation}` : operation,
        });
      },
    },
  }) as unknown as PrismaClient;

  /**
   * `$transaction` has to be wrapped from the outside.
   *
   * The `query` hook above never fires for it — Prisma treats a
   * transaction as a container rather than an operation — so the hook sees
   * only the statements inside, with nothing to tell it they are in one.
   * Caught by `verify:db-retry`, which watched a two-statement batch make
   * four connection attempts where it should have made one.
   */
  return new Proxy(extended, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property !== "$transaction" || typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]) =>
        inTransaction.run(true, () =>
          (value as (...a: unknown[]) => unknown).apply(target, args),
        );
    },
  });
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}
