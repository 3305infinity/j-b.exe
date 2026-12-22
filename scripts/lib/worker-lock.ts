import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * One worker per machine, and a way to stop it that works on Windows.
 *
 * ## Why a lock file
 *
 * The worker is designed to be restarted rather than to survive
 * everything, which means something restarts it — and nothing here
 * checks whether the last one is still running. Two workers against one
 * Redis is not a correctness problem (BullMQ locks each job), but it is
 * a connection problem: each one opens its own Postgres pool out of a
 * budget of fifteen, and a second worker is the difference between
 * fitting and not.
 *
 * ## Why a stop file, when the process already handles SIGTERM
 *
 * Because on Windows it cannot receive one. Node documents that
 * `SIGINT`, `SIGTERM` and `SIGKILL` sent to *another* process on Windows
 * all cause unconditional termination — the handler never runs — and
 * `taskkill` without `/F` refuses outright, reporting that the process
 * "can only be terminated forcefully". The existing `shutdown()` is
 * reachable only by typing Ctrl-C into the worker's own console, so a
 * worker started in the background has no graceful stop at all.
 *
 * That is not theoretical: stopping this worker meant force-killing it,
 * and the next one started by reporting four ingestion jobs "stalled and
 * was requeued" — exactly the in-flight work a graceful stop exists to
 * drain.
 *
 * So the worker watches for a file. `npm run worker:stop` creates it,
 * the worker notices within a second and runs the same `shutdown()` path
 * a Ctrl-C would. No signals, no platform differences.
 */

const DIR = join(process.cwd(), ".worker");
const LOCK = join(DIR, "worker.lock");
const STOP = join(DIR, "stop");

/** How often the worker looks for a stop request. */
const WATCH_INTERVAL_MS = 1000;

interface LockFile {
  pid: number;
  startedAt: string;
  poolMax: string;
}

function readLock(): LockFile | null {
  try {
    return JSON.parse(readFileSync(LOCK, "utf8")) as LockFile;
  } catch {
    return null;
  }
}

/** Whether a pid is a process that still exists. */
function alive(pid: number): boolean {
  try {
    // Signal 0 performs the permission and existence check without
    // delivering anything — the one signal operation that behaves the
    // same on Windows as it does elsewhere.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists and belongs to somebody else, which still
    // counts as running.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface ClaimResult {
  ok: boolean;
  /** The worker already holding the lock, when the claim failed. */
  heldBy?: LockFile;
}

/**
 * Take the single-instance lock, or report who holds it.
 *
 * A lock naming a dead pid is stale — a force-killed worker never gets
 * to clean up — so it is taken over rather than treated as a conflict.
 */
export function claimSingleInstance(): ClaimResult {
  mkdirSync(DIR, { recursive: true });

  const existing = readLock();
  if (existing && existing.pid !== process.pid && alive(existing.pid)) {
    return { ok: false, heldBy: existing };
  }

  // A stop file left by a previous run would stop this one immediately.
  rmSync(STOP, { force: true });

  writeFileSync(
    LOCK,
    JSON.stringify(
      {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        poolMax: process.env.DATABASE_POOL_MAX ?? "(default)",
      } satisfies LockFile,
      null,
      2,
    ),
  );

  return { ok: true };
}

/** Drop the lock. Safe to call when it is not held. */
export function releaseSingleInstance(): void {
  const existing = readLock();
  if (!existing || existing.pid === process.pid) {
    rmSync(LOCK, { force: true });
  }
  rmSync(STOP, { force: true });
}

/**
 * Call `onStop` when a stop is requested.
 *
 * Returns a disposer so shutdown can clear the timer; the timer is
 * unref'd so it can never be the reason the process stays alive.
 */
export function watchForStopRequest(onStop: () => void): () => void {
  const timer = setInterval(() => {
    if (existsSync(STOP)) {
      rmSync(STOP, { force: true });
      onStop();
    }
  }, WATCH_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Ask the running worker to shut down. Used by `npm run worker:stop`. */
export function requestStop(): { ok: boolean; message: string } {
  const existing = readLock();
  if (!existing) {
    return { ok: false, message: "No worker lock found — nothing is running." };
  }
  if (!alive(existing.pid)) {
    rmSync(LOCK, { force: true });
    return {
      ok: false,
      message: `Lock named pid ${existing.pid}, which is not running. Removed the stale lock.`,
    };
  }

  mkdirSync(dirname(STOP), { recursive: true });
  writeFileSync(STOP, new Date().toISOString());
  return {
    ok: true,
    message: `Asked worker pid ${existing.pid} (up since ${existing.startedAt}) to shut down.`,
  };
}

export function describeLock(): LockFile | null {
  const existing = readLock();
  if (!existing) return null;
  return alive(existing.pid) ? existing : null;
}
