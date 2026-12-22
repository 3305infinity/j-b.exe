/**
 * What is running, and what budget it holds.
 *
 *     npm run worker:status
 */
import { describeLock } from "./lib/worker-lock";
import { scriptPoolMax } from "./lib/budget";

const held = describeLock();

console.log("Worker");
if (held) {
  const up = Date.now() - Date.parse(held.startedAt);
  console.log(`  running   pid=${held.pid}  up=${Math.round(up / 60000)}min  DATABASE_POOL_MAX=${held.poolMax}`);
} else {
  console.log("  not running (no live lock)");
}

console.log("\nConnection budgets (Supabase session pooler allows 15)");
console.log(`  server / worker   DATABASE_POOL_MAX        ${process.env.DATABASE_POOL_MAX ?? "(default 5)"}`);
console.log(`  this script       SCRIPT_DATABASE_POOL_MAX ${scriptPoolMax()}`);
console.log("\nSessions in use: npm run db:connections");
