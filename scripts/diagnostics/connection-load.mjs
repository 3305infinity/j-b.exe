/**
 * How many Postgres connections does a request actually open?
 *
 *     node scripts/diagnostics/connection-load.mjs [baseUrl] [--container=NAME]
 *
 * Gate 11.1 measured 43 connections for one `/api/opportunities/sections`
 * request and 101 across a journey run, against a pooler that allows
 * fifteen clients for the whole project. The cause was `getPrisma()`
 * building a new client — and a new pool — on every call under a
 * production NODE_ENV. This measures the same thing again, so the fix is
 * demonstrated rather than asserted.
 *
 * Method: sample `pg_stat_activity` continuously in one process while
 * driving requests in another, and report the peak. A before/after
 * reading taken at rest would show nothing — the pools drained after
 * their 10s idle timeout, so the problem was never visible except while
 * it was happening.
 *
 * Three loads, because they fail differently:
 *   1. one request, cold
 *   2. the same request repeated in series — does it reuse, or accrete?
 *   3. several at once — does concurrency multiply pools?
 *
 * Point it at a *production build* (`next start`). Under `next dev`,
 * NODE_ENV is "development" and the old code cached correctly, so a dev
 * server shows nothing wrong either way.
 *
 * Read-only against the app; it issues GETs and counts connections.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

const args = process.argv.slice(2);
const BASE = args.find((a) => a.startsWith("http")) ?? "http://localhost:3100";
const CONTAINER =
  args.find((a) => a.startsWith("--container="))?.slice(12) ?? "jb-journey-db";
const ENDPOINT =
  args.find((a) => a.startsWith("--path="))?.slice(7) ??
  "/api/opportunities/sections";

async function connections() {
  try {
    const { stdout } = await run("docker", [
      "exec",
      CONTAINER,
      "psql",
      "-U",
      "journey",
      "-d",
      "journey",
      "-t",
      "-A",
      "-c",
      "SELECT count(*) FROM pg_stat_activity WHERE datname='journey' AND backend_type='client backend';",
    ]);
    return Number(stdout.trim());
  } catch {
    return null;
  }
}

/** Samples until `stop()` is called, and reports the peak it saw. */
function sampler() {
  let running = true;
  let peak = 0;
  const done = (async () => {
    while (running) {
      const n = await connections();
      if (n !== null && n > peak) peak = n;
    }
    return peak;
  })();
  return {
    stop: async () => {
      running = false;
      return done;
    },
  };
}

async function measure(label, drive) {
  // Let whatever the last load opened fall out of the pool first, so one
  // measurement cannot inherit another's connections.
  await new Promise((r) => setTimeout(r, 12000));
  const atRest = await connections();
  const s = sampler();
  const started = Date.now();
  await drive();
  const peak = await s.stop();
  const elapsed = Date.now() - started;
  console.log(
    `  ${label.padEnd(42)} at rest ${String(atRest).padStart(3)} → peak ${String(peak).padStart(3)}   (${elapsed}ms)`,
  );
  return peak;
}

const get = async () => {
  const res = await fetch(BASE + ENDPOINT);
  await res.text();
  return res.status;
};

console.log("=".repeat(84));
console.log(`Connection load — ${BASE}${ENDPOINT}`);
console.log("=".repeat(84));

const status = await get();
console.log(`endpoint answers HTTP ${status}\n`);

await measure("1 request, cold", () => get());
await measure("5 requests in series", async () => {
  for (let i = 0; i < 5; i++) await get();
});
await measure("5 requests at once", () => Promise.all(Array.from({ length: 5 }, get)));
await measure("10 requests at once", () =>
  Promise.all(Array.from({ length: 10 }, get)),
);

console.log(
  "\nDATABASE_POOL_MAX bounds one client's pool. With a single shared\n" +
    "client, every figure above should sit at or under it; a figure that\n" +
    "scales with the request count means a client per call.",
);
