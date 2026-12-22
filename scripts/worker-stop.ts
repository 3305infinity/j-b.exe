/**
 * Ask the running worker to shut down gracefully.
 *
 *     npm run worker:stop
 *
 * Exists because a worker started in the background cannot be signalled
 * on Windows — see `lib/worker-lock.ts`. This writes the stop file the
 * worker watches for, which puts it through the same shutdown path a
 * Ctrl-C would: active jobs finish, queues close, and the Postgres pool
 * is released rather than being torn down by process exit.
 */
import { describeLock, requestStop } from "./lib/worker-lock";

const held = describeLock();
if (held) {
  console.log(
    `Worker pid ${held.pid}, up since ${held.startedAt}, DATABASE_POOL_MAX=${held.poolMax}`,
  );
}

const result = requestStop();
console.log(result.message);
if (result.ok) {
  console.log("It shuts down within a second or two; watch the worker's log for \"Shutdown complete.\"");
}
process.exit(result.ok ? 0 : 1);
