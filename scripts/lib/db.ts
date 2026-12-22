import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { scriptPoolMax } from "./budget";
import { withRetries } from "../../src/server/db";

/**
 * The Prisma client a CLI script should use.
 *
 * ## The bug this exists to stop
 *
 * Every script here used to build its own client like this:
 *
 *     new PrismaClient({ adapter: new PrismaPg({ connectionString }) })
 *
 * which looks bounded and is not. `PrismaPg` passes its options straight
 * to a `pg.Pool`, and a `pg.Pool` with no `max` defaults to **ten**
 * connections. `DATABASE_POOL_MAX` is read in exactly one place —
 * `src/server/db.ts` — so none of those scripts ever honoured it. Running
 * `DATABASE_POOL_MAX=2 npm run some-pilot` set an environment variable
 * that nothing read, and the script opened up to ten anyway.
 *
 * Supabase's session pooler allows fifteen clients for the whole project.
 * The arithmetic that produced a four-day outage:
 *
 *     worker (getPrisma, budget 3)      3
 *     next dev server (getPrisma)       5
 *     one CLI script (believed 2)      10
 *                                      --
 *                                      18   > 15
 *
 * and the worker — the process that cannot simply be re-run — is the one
 * that lost the race, 1,273 times.
 *
 * ## The budget
 *
 * Three, deliberately smaller than the server's five. A script is one
 * sequential job; it does not serve concurrent requests, and the few
 * places that want parallelism bound it themselves. Three leaves room
 * for the worker and the dev server to both be up while a script runs,
 * which is the normal state of this machine.
 *
 * `SCRIPT_DATABASE_POOL_MAX` overrides it for a script that genuinely
 * needs more, without raising the budget for every script at once —
 * which is what setting `DATABASE_POOL_MAX` globally would do.
 */
/** Clients handed out here, so the exit hook can close all of them. */
const open = new Set<PrismaClient>();
let hooked = false;

/**
 * Release the pool before the process ends.
 *
 * Supabase counts a client until its connection actually ends, so a
 * script that exits without closing holds slots out of a budget of
 * fifteen until a keepalive notices. `beforeExit` covers the ordinary
 * path; the signal handlers cover Ctrl-C, which is how a long pilot
 * usually ends.
 */
function installExitHook() {
  if (hooked) return;
  hooked = true;

  const close = async () => {
    await Promise.all(
      [...open].map((client) => client.$disconnect().catch(() => undefined)),
    );
    open.clear();
  };

  process.once("beforeExit", () => {
    void close();
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void close().then(() => process.exit(signal === "SIGINT" ? 130 : 143));
    });
  }
}

export function createScriptPrisma(options: { max?: number } = {}): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL is not set. Scripts that touch the database need it; " +
        "load it from .env with `import \"dotenv/config\"` at the top of the script.",
    );
  }

  const max = scriptPoolMax(options.max);

  const client = withRetries(
    new PrismaClient({
      adapter: new PrismaPg({
        connectionString,
        max,
        // Same reasoning as the server's client: an unbounded wait for a
        // connection turns pooler exhaustion into a silent hang rather
        // than an error the caller can retry or report.
        connectionTimeoutMillis: Number(
          process.env.DATABASE_CONNECT_TIMEOUT_MS ?? 15_000,
        ),
        idleTimeoutMillis: Number(process.env.DATABASE_IDLE_TIMEOUT_MS ?? 10_000),
        statement_timeout: Number(
          process.env.DATABASE_STATEMENT_TIMEOUT_MS ?? 120_000,
        ),
        keepAlive: true,
      }),
      log: ["error"],
    }),
  );

  open.add(client);
  installExitHook();

  return client;
}

