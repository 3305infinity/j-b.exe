/**
 * Bounded retries for database failures that provably never ran.
 *
 * Supabase's session pooler allows 15 clients for the whole project, shared
 * by the app, the workers and any CLI run. When they are all taken, the
 * pooler refuses the *connection* with EMAXCONNSESSION — and because the app
 * had no retry, a single busy moment surfaced to the user as an HTTP 500 on
 * Explore ("Could not load opportunities") even though the database was
 * healthy a second later.
 *
 * The safety argument for retrying at all rests on one distinction, and the
 * whole module is built around it:
 *
 *   A connection that was never established cannot have run a statement.
 *
 * Everything classified as retryable here fails *before* a statement reaches
 * a server — the pooler rejects the startup packet, or our own pool gives up
 * waiting to hand one out. Nothing was sent, so nothing can have been applied
 * twice, and replaying is safe even for a non-idempotent write such as
 * `user.create`. That is why this module refuses to retry a connection that
 * dropped mid-statement: a COMMIT whose acknowledgement was lost looks like a
 * connection error and may well have committed. Those are left to fail, and
 * the ingestion pipeline keeps its own retry for them because its writes are
 * idempotent on (sourceId, externalId) and it can prove what it is replaying.
 *
 * Error shapes were taken from the real thing rather than guessed; see
 * `scripts/verify-db-retry.ts`, which replays Supavisor's actual wire-level
 * ErrorResponse at a local socket. Two of them matter:
 *
 *   - Prisma wraps driver errors as P2039 (typed operations) or P2010 (raw),
 *     and puts the Postgres SQLSTATE in `meta.driverAdapterError.cause`.
 *     Prisma's own code cannot be used to decide this: a bad password and a
 *     full pooler both arrive as the same code. The SQLSTATE is the signal.
 *   - A pool-acquisition timeout never reaches Prisma's error mapping at all.
 *     It is a plain `Error` with no code, identifiable only by message.
 */

/** The initial attempt, then at most this many more. */
export const MAX_RETRIES = 2;

/**
 * Roughly 250ms then 750ms. Jittered by ±20% so that several requests
 * knocked back by the same full pooler do not all return together and
 * refill it in lockstep.
 */
export const BACKOFF_MS = [250, 750] as const;
const JITTER = 0.2;

/**
 * SQLSTATEs that mean "this connection was never usable".
 *
 * Deliberately short. Every entry denies service at connection setup, so a
 * statement cannot have been executed:
 *
 *   53300  too_many_connections — the server or pooler is at capacity
 *   57P03  cannot_connect_now   — the server is starting up or recovering
 *   08004  rejected connection  — the server refused the startup request
 *
 * Codes for a connection that *broke* are intentionally absent: 08006
 * (connection_failure), 08003 (connection_does_not_exist) and 57P01
 * (admin_shutdown) can all arrive after a statement was sent, and replaying
 * one of those could duplicate a write.
 */
const NEVER_CONNECTED_SQLSTATES = new Set(["53300", "57P03", "08004"]);

/**
 * Supavisor reports pooler exhaustion with SQLSTATE XX000 — "internal
 * error", far too broad to retry on its own — and names the real reason in
 * the message instead. Matching the token keeps XX000 from becoming a
 * blanket retry for every internal error Postgres can raise.
 */
const POOLER_FULL_TOKEN = "EMAXCONNSESSION";

/**
 * node-postgres failing to hand out a connection within
 * `connectionTimeoutMillis`. Both wordings exist across versions and paths.
 */
const POOL_TIMEOUT_PATTERNS = [
  "connection terminated due to connection timeout",
  "timeout exceeded when trying to connect",
];

export interface DbErrorClass {
  /** Whether replaying the operation is provably safe. */
  retryable: boolean;
  /** Short, non-sensitive label for logs: a SQLSTATE or a known token. */
  code: string;
}

interface DriverCause {
  code?: unknown;
  originalCode?: unknown;
  message?: unknown;
  originalMessage?: unknown;
}

/** Pull the driver-level cause out of a Prisma error, if there is one. */
function driverCause(error: unknown): DriverCause | null {
  if (typeof error !== "object" || error === null) return null;
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return null;
  const adapterError = (meta as { driverAdapterError?: unknown })
    .driverAdapterError;
  if (typeof adapterError !== "object" || adapterError === null) return null;
  const cause = (adapterError as { cause?: unknown }).cause;
  if (typeof cause !== "object" || cause === null) return null;
  return cause as DriverCause;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Decide whether an error is one of the connection failures above.
 *
 * Anything not positively recognised is reported as not retryable, so an
 * unfamiliar error fails on its first attempt rather than three times.
 */
export function classifyDbError(error: unknown): DbErrorClass {
  const cause = driverCause(error);

  if (cause) {
    const sqlstate = asString(cause.code) || asString(cause.originalCode);
    const message =
      asString(cause.message) || asString(cause.originalMessage);

    if (message.includes(POOLER_FULL_TOKEN)) {
      return { retryable: true, code: POOLER_FULL_TOKEN };
    }
    if (NEVER_CONNECTED_SQLSTATES.has(sqlstate)) {
      return { retryable: true, code: sqlstate };
    }
    return { retryable: false, code: sqlstate || "unknown" };
  }

  /*
   * No driver cause: either our own pool timed out handing one over, or it
   * is an ordinary application error that has no business being retried.
   */
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    if (POOL_TIMEOUT_PATTERNS.some((p) => message.includes(p))) {
      return { retryable: true, code: "POOL_TIMEOUT" };
    }
    /*
     * The pooler can also refuse before Prisma's mapping gets involved, in
     * which case the token is all that is left to go on.
     */
    if (error.message.includes(POOLER_FULL_TOKEN)) {
      return { retryable: true, code: POOLER_FULL_TOKEN };
    }
  }

  return { retryable: false, code: "unknown" };
}

function jittered(baseMs: number): number {
  const spread = baseMs * JITTER;
  return Math.round(baseMs - spread + Math.random() * spread * 2);
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export interface RetryLogEntry {
  operation: string;
  code: string;
  attempt: number;
  delayMs?: number;
  outcome: "retrying" | "recovered" | "exhausted";
}

/**
 * Where retry activity is reported.
 *
 * Only the operation name, the classified code and the attempt are ever
 * written. No connection string, no credentials, no query arguments and no
 * row data — a retry log is not a place to leak the `where` clause of a
 * query about a particular user. Swappable so tests can read it without
 * parsing stderr.
 */
type RetryEventSink = (entry: RetryLogEntry) => void;

let onRetryEvent: RetryEventSink = (entry) => {
  const where = `database ${entry.operation} [${entry.code}]`;
  if (entry.outcome === "retrying") {
    console.warn(
      `${where}: transient failure, retry ${entry.attempt}/${MAX_RETRIES} in ${entry.delayMs}ms`,
    );
  } else if (entry.outcome === "recovered") {
    console.warn(`${where}: recovered after ${entry.attempt} retry attempt(s)`);
  } else {
    console.error(
      `${where}: still failing after ${entry.attempt} retry attempt(s), giving up`,
    );
  }
};

/** Test seam. Returns a function that puts the previous sink back. */
export function setRetryEventSink(sink: RetryEventSink): () => void {
  const previous = onRetryEvent;
  onRetryEvent = sink;
  return () => {
    onRetryEvent = previous;
  };
}

/**
 * Run `operation`, retrying only failures that provably never ran.
 *
 * The original error is thrown once the budget is spent — callers and error
 * reporting see exactly what the database said, not a wrapper.
 */
export async function withDbRetry<T>(
  operation: () => Promise<T>,
  options: { name?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const name = options.name ?? "query";

  for (let attempt = 0; ; attempt++) {
    try {
      const result = await operation();
      if (attempt > 0) {
        onRetryEvent({
          operation: name,
          code: "ok",
          attempt,
          outcome: "recovered",
        });
      }
      return result;
    } catch (error) {
      const { retryable, code } = classifyDbError(error);

      if (!retryable || attempt >= MAX_RETRIES) {
        if (retryable) {
          onRetryEvent({
            operation: name,
            code,
            attempt,
            outcome: "exhausted",
          });
        }
        throw error;
      }

      /*
       * A caller that has already given up — a cancelled request, a closed
       * connection — gets the database's error immediately rather than
       * holding a slot for a second longer.
       */
      if (options.signal?.aborted) throw error;

      const delayMs = jittered(BACKOFF_MS[attempt] ?? BACKOFF_MS.at(-1)!);
      onRetryEvent({
        operation: name,
        code,
        attempt: attempt + 1,
        delayMs,
        outcome: "retrying",
      });

      try {
        await sleep(delayMs, options.signal);
      } catch {
        // Aborted while waiting: surface the database error, not the abort.
        throw error;
      }
    }
  }
}
