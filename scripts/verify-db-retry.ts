/**
 * Bounded retries for pooler exhaustion.
 *
 *     npm run verify:db-retry
 *
 * Supabase's session pooler allows 15 clients project-wide. When they are
 * all taken it refuses the connection with EMAXCONNSESSION, and before this
 * change that surfaced to the user as an HTTP 500 — "Could not load
 * opportunities" — on a database that was fine a second later.
 *
 * Retrying a database call is only safe when the call cannot have run, so
 * most of what follows is about the boundary: pooler exhaustion is replayed,
 * a unique-constraint violation is not, and a connection that dropped
 * mid-statement is not either, because a lost COMMIT acknowledgement is
 * indistinguishable from one that succeeded.
 *
 * Nothing here touches Supabase. A local socket speaks just enough of the
 * Postgres wire protocol to send the ErrorResponse the pooler sends, so the
 * errors under test are the genuine article — Prisma wraps them exactly as
 * it would in production — while the test stays runnable offline and cannot
 * consume a connection from the very budget it is about.
 */
import "dotenv/config";

import net from "node:net";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import {
  BACKOFF_MS,
  MAX_RETRIES,
  classifyDbError,
  setRetryEventSink,
  withDbRetry,
  type RetryLogEntry,
} from "../src/server/db-retry";
import { withRetries } from "../src/server/db";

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

/* ------------------------------------------------------------------ *
 * A Postgres that only knows how to say no.
 * ------------------------------------------------------------------ */

interface Failure {
  severity: string;
  code: string;
  message: string;
}

/** The pooler's answer when all 15 session slots are taken. */
const POOLER_FULL: Failure = {
  severity: "FATAL",
  code: "XX000",
  message:
    "(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15",
};

function errorResponse({ severity, code, message }: Failure): Buffer {
  const parts: Buffer[] = [];
  for (const [tag, value] of [
    ["S", severity],
    ["V", severity],
    ["C", code],
    ["M", message],
  ] as const) {
    parts.push(Buffer.from(tag, "ascii"), Buffer.from(value, "utf8"), Buffer.from([0]));
  }
  parts.push(Buffer.from([0]));
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(5);
  header.write("E", 0, "ascii");
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

interface FakeServer {
  url: string;
  /** TCP connections accepted — i.e. how many times we tried to connect. */
  attempts: () => number;
  close: () => Promise<void>;
}

/**
 * `mode: "reject"` answers every startup packet with `failure`.
 * `mode: "silent"` accepts the socket and never speaks, which is how a
 * pool-acquisition timeout is produced.
 */
async function fakePostgres(
  failure: Failure,
  mode: "reject" | "silent" = "reject",
): Promise<FakeServer> {
  let attempts = 0;
  const sockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    attempts++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    if (mode === "silent") return;

    const reply = () => {
      socket.write(errorResponse(failure));
      socket.end();
    };
    socket.once("data", (first) => {
      // Decline SSL, then wait for the real startup packet.
      if (first.length === 8 && first.readInt32BE(4) === 80877103) {
        socket.write(Buffer.from("N", "ascii"));
        socket.once("data", reply);
        return;
      }
      reply();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;

  return {
    url: `postgresql://u:p@127.0.0.1:${port}/db`,
    attempts: () => attempts,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function clientFor(url: string, connectTimeoutMs = 4000) {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      max: 1,
      connectionTimeoutMillis: connectTimeoutMs,
      idleTimeoutMillis: 1000,
    }),
    log: [],
  });
}

/** Run an operation against a server that always fails, and keep the error. */
async function errorFrom(
  failure: Failure,
  run: (client: PrismaClient) => Promise<unknown>,
): Promise<unknown> {
  const server = await fakePostgres(failure);
  const client = clientFor(server.url);
  let caught: unknown;
  try {
    await run(client);
    caught = new Error("expected a failure, got none");
  } catch (error) {
    caught = error;
  }
  await client.$disconnect().catch(() => undefined);
  await server.close();
  return caught;
}

/* ------------------------------------------------------------------ *
 * Tests
 * ------------------------------------------------------------------ */

async function classification() {
  console.log("Which failures may be replayed");

  const pooler = await errorFrom(POOLER_FULL, (c) => c.opportunity.count());
  check(
    "pooler exhaustion (EMAXCONNSESSION) is retryable",
    classifyDbError(pooler).retryable,
    classifyDbError(pooler).code,
  );

  const tooMany = await errorFrom(
    { severity: "FATAL", code: "53300", message: "sorry, too many clients already" },
    (c) => c.opportunity.count(),
  );
  check(
    "too_many_connections (53300) is retryable",
    classifyDbError(tooMany).retryable,
    classifyDbError(tooMany).code,
  );

  /*
   * The important negative. A bad password arrives as the same Prisma error
   * code as a full pooler (P2039), so anything keying on Prisma's code
   * instead of the SQLSTATE would retry a credential failure three times.
   */
  const auth = await errorFrom(
    {
      severity: "FATAL",
      code: "28P01",
      message: 'password authentication failed for user "u"',
    },
    (c) => c.opportunity.count(),
  );
  check(
    "an authentication failure is not retryable",
    !classifyDbError(auth).retryable,
    classifyDbError(auth).code,
  );

  const unique = await errorFrom(
    {
      severity: "ERROR",
      code: "23505",
      message: 'duplicate key value violates unique constraint "Opportunity_pkey"',
    },
    (c) => c.opportunity.count(),
  );
  check(
    "a unique-constraint violation is not retryable",
    !classifyDbError(unique).retryable,
    classifyDbError(unique).code,
  );

  const syntax = await errorFrom(
    { severity: "ERROR", code: "42601", message: "syntax error at or near \"SELCT\"" },
    (c) => c.$queryRaw`SELECT 1`,
  );
  check(
    "a malformed query is not retryable",
    !classifyDbError(syntax).retryable,
    classifyDbError(syntax).code,
  );

  /*
   * The subtle one, and the reason this module does not simply retry every
   * connection-class error: 57P01 can arrive after a statement was sent, so
   * a replay could apply a write twice.
   */
  const dropped = await errorFrom(
    {
      severity: "FATAL",
      code: "57P01",
      message: "terminating connection due to administrator command",
    },
    (c) => c.opportunity.count(),
  );
  check(
    "a connection dropped mid-statement is not retryable",
    !classifyDbError(dropped).retryable,
    classifyDbError(dropped).code,
  );

  check(
    "an ordinary application exception is not retryable",
    !classifyDbError(new TypeError("cannot read properties of undefined")).retryable,
  );

  // Our own pool giving up: a plain Error with no code at all.
  {
    const server = await fakePostgres(POOLER_FULL, "silent");
    const client = clientFor(server.url, 1200);
    let caught: unknown;
    try {
      await client.opportunity.count();
    } catch (error) {
      caught = error;
    }
    await client.$disconnect().catch(() => undefined);
    await server.close();
    check(
      "a pool-acquisition timeout is retryable",
      classifyDbError(caught).retryable,
      classifyDbError(caught).code,
    );
  }
}

async function retryBehaviour() {
  console.log("\nThe retry budget");

  const events: RetryLogEntry[] = [];
  const restore = setRetryEventSink((entry) => events.push(entry));

  const poolerError = await errorFrom(POOLER_FULL, (c) => c.opportunity.count());

  // 1. Transient, then success.
  {
    events.length = 0;
    let calls = 0;
    const value = await withDbRetry(
      async () => {
        calls++;
        if (calls === 1) throw poolerError;
        return "ok";
      },
      { name: "test.transientThenSuccess" },
    );
    check("a transient failure then success returns the result", value === "ok");
    check("it ran exactly twice", calls === 2, `${calls} calls`);
    check(
      "the recovery is logged",
      events.some((e) => e.outcome === "recovered"),
    );
  }

  // 2. Budget exhausted.
  {
    events.length = 0;
    let calls = 0;
    let thrown: unknown;
    const startedAt = Date.now();
    try {
      await withDbRetry(
        async () => {
          calls++;
          throw poolerError;
        },
        { name: "test.alwaysTransient" },
      );
    } catch (error) {
      thrown = error;
    }
    const elapsed = Date.now() - startedAt;

    check(
      `it gives up after ${MAX_RETRIES} retries`,
      calls === MAX_RETRIES + 1,
      `${calls} calls`,
    );
    check("the original error is preserved", thrown === poolerError);
    check(
      "the exhaustion is logged",
      events.some((e) => e.outcome === "exhausted"),
    );

    /*
     * Backoff is jittered by ±20%, so the window is the sum of the floors
     * to the sum of the ceilings, with slack for a slow machine.
     */
    const floor = BACKOFF_MS.reduce((a, b) => a + b, 0) * 0.8;
    check(
      "it backed off between attempts",
      elapsed >= floor,
      `${elapsed}ms, at least ${Math.round(floor)}ms`,
    );
    check(
      "the delays are logged",
      events
        .filter((e) => e.outcome === "retrying")
        .every((e) => typeof e.delayMs === "number" && e.delayMs > 0),
    );
  }

  // 3. A non-retryable database error fails immediately.
  {
    let calls = 0;
    const unique = await errorFrom(
      {
        severity: "ERROR",
        code: "23505",
        message: "duplicate key value violates unique constraint",
      },
      (c) => c.opportunity.count(),
    );
    try {
      await withDbRetry(async () => {
        calls++;
        throw unique;
      });
    } catch {
      /* expected */
    }
    check("a constraint violation runs once", calls === 1, `${calls} calls`);
  }

  // 4. An ordinary application exception fails immediately.
  {
    let calls = 0;
    let thrown: unknown;
    const boom = new TypeError("boom");
    try {
      await withDbRetry(async () => {
        calls++;
        throw boom;
      });
    } catch (error) {
      thrown = error;
    }
    check("an application exception runs once", calls === 1, `${calls} calls`);
    check("and is rethrown unchanged", thrown === boom);
  }

  // 5. A non-idempotent write is not replayed when the outcome is unknown.
  {
    const dropped = await errorFrom(
      {
        severity: "FATAL",
        code: "08006",
        message: "connection failure",
      },
      (c) =>
        c.user.create({
          data: {
            id: "verify-db-retry",
            email: "verify-db-retry@example.invalid",
            name: "n",
            emailVerified: false,
          },
        }),
    );
    let inserts = 0;
    try {
      await withDbRetry(
        async () => {
          inserts++;
          throw dropped;
        },
        { name: "test.nonIdempotentWrite" },
      );
    } catch {
      /* expected */
    }
    check(
      "a write whose connection dropped is attempted once, not replayed",
      inserts === 1,
      `${inserts} attempts`,
    );
  }

  // 6. Cancellation.
  {
    const controller = new AbortController();
    let calls = 0;
    let thrown: unknown;
    try {
      await withDbRetry(
        async () => {
          calls++;
          controller.abort();
          throw poolerError;
        },
        { name: "test.cancelled", signal: controller.signal },
      );
    } catch (error) {
      thrown = error;
    }
    check("an aborted caller stops retrying", calls === 1, `${calls} calls`);
    check("and still sees the database error", thrown === poolerError);
  }

  restore();
}

async function throughTheRealClient() {
  console.log("\nThrough the application's own client");

  /*
   * `getPrisma()` is deliberately not used: it reads DATABASE_URL and would
   * spend a connection from the very budget this is about. `withRetries` is
   * the same extension the app installs, put over a fake server instead —
   * so what is under test is the real wiring, counted at the socket.
   */
  const restore = setRetryEventSink(() => {});

  // A read, retried: the connection is refused three times in total.
  {
    const server = await fakePostgres(POOLER_FULL);
    const client = withRetries(clientFor(server.url));
    await client.opportunity.count().catch(() => undefined);
    check(
      "a read is retried to the full budget",
      server.attempts() === MAX_RETRIES + 1,
      `${server.attempts()} connection attempts`,
    );
    await client.$disconnect().catch(() => undefined);
    await server.close();
  }

  // A credential failure is not retried, even through the extension.
  {
    const server = await fakePostgres({
      severity: "FATAL",
      code: "28P01",
      message: 'password authentication failed for user "u"',
    });
    const client = withRetries(clientFor(server.url));
    await client.opportunity.count().catch(() => undefined);
    check(
      "an authentication failure connects once",
      server.attempts() === 1,
      `${server.attempts()} connection attempts`,
    );
    await client.$disconnect().catch(() => undefined);
    await server.close();
  }

  /*
   * The guard that matters most. A batch `$transaction` must not have its
   * individual statements replayed; if the AsyncLocalStorage guard in
   * `db.ts` were not working, this would show more than one attempt.
   */
  {
    const server = await fakePostgres(POOLER_FULL);
    const client = withRetries(clientFor(server.url));
    await client
      .$transaction([client.opportunity.count(), client.opportunity.count()])
      .catch(() => undefined);
    check(
      "a transaction is not retried",
      server.attempts() === 1,
      `${server.attempts()} connection attempts`,
    );
    await client.$disconnect().catch(() => undefined);
    await server.close();
  }

  restore();
}

async function poolBudget() {
  console.log("\nThe 15-client budget");

  const configured = Number(process.env.DATABASE_POOL_MAX ?? 5);
  check(
    "a per-process pool cap is configured",
    Number.isFinite(configured) && configured > 0,
    `${configured}`,
  );

  /*
   * The app and the worker are the two long-lived processes. Both read the
   * same variable, so the budget is two times the cap, and the remainder
   * has to cover CLI runs, migrations and a human with a psql session.
   */
  const SUPABASE_SESSION_LIMIT = 15;
  const LONG_LIVED_PROCESSES = 2;
  const reserved = SUPABASE_SESSION_LIMIT - configured * LONG_LIVED_PROCESSES;
  check(
    "the app and worker together fit inside 15 clients",
    configured * LONG_LIVED_PROCESSES <= SUPABASE_SESSION_LIMIT,
    `${configured} x ${LONG_LIVED_PROCESSES} = ${configured * LONG_LIVED_PROCESSES}`,
  );
  check(
    "with headroom left for CLI and operational connections",
    reserved >= 3,
    `${reserved} spare`,
  );
}

async function shutdown() {
  console.log("\nGraceful shutdown");

  const server = await fakePostgres(POOLER_FULL);
  const client = clientFor(server.url);
  await client.opportunity.count().catch(() => undefined);

  let disconnected = true;
  try {
    await client.$disconnect();
  } catch {
    disconnected = false;
  }
  check("the client disconnects without throwing", disconnected);

  // A second disconnect is what a double SIGTERM does.
  let twice = true;
  try {
    await client.$disconnect();
  } catch {
    twice = false;
  }
  check("disconnecting twice is safe", twice);

  await server.close();
}

async function main() {
  console.log("Database retries\n");
  await classification();
  await retryBehaviour();
  await throughTheRealClient();
  await poolBudget();
  await shutdown();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main();
