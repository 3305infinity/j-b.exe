/**
 * The invariants that keep this project inside its free tiers.
 *
 *     npm run verify:budget
 *
 * Three unrelated-looking things, which fail in the same way: silently,
 * in production, long after the change that caused them.
 *
 *  - **Connection budgets.** Supabase's session pooler allows fifteen
 *    clients for the whole project. Every process that opens a pool
 *    spends from that one number, and the arithmetic is not checked
 *    anywhere at runtime — a process added with a default pool is how
 *    this repository lost four days to EMAXCONNSESSION.
 *  - **Cache policy.** `publicJson` puts a response in a shared cache
 *    keyed by URL. A route that reads a session and then calls it
 *    publishes one reader's data to everyone, and nothing about that
 *    looks wrong in review. So the rule is checked mechanically: no
 *    route may both read a session and cache publicly.
 *  - **Scheduler ownership.** Recurring work must have exactly one
 *    driver. Two is not a crash; it is every sync running twice.
 *
 * Nothing here touches the network or the database.
 */
import "dotenv/config";

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_SCRIPT_POOL_MAX, scriptPoolMax } from "./lib/budget";
import { MemoryBudgetTracker } from "../src/server/intelligence/llm/budget";
import {
  getLlmConfig,
  resetLlmConfig,
} from "../src/server/intelligence/llm/config";
import {
  DELEGABLE_TASKS,
  describeOwnership,
  schedulerOwner,
  workerOwnsTask,
} from "../src/server/scheduler-owner";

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

function section(title: string) {
  console.log(`\n${title}`);
}

/* ========================================================================= */
/* Connection budgets                                                        */
/* ========================================================================= */

/** What the session pooler allows the whole project. */
const POOLER_CAP = 15;

/**
 * The processes that can be up at once on a developer machine, with the
 * pool each one takes. These are the documented defaults, not a wish:
 * `src/server/db.ts` reads DATABASE_POOL_MAX (default 5) and
 * `scripts/lib/budget.ts` reads SCRIPT_DATABASE_POOL_MAX (default 3).
 */
const ROLES = [
  { name: "next dev / Vercel function", pool: 5, source: "DATABASE_POOL_MAX default in src/server/db.ts" },
  { name: "worker", pool: 5, source: "same default; getPrisma()" },
  { name: "one CLI script", pool: DEFAULT_SCRIPT_POOL_MAX, source: "scripts/lib/budget.ts" },
];

function budgets() {
  section("Connection budgets (Supabase session pooler allows 15)");

  const total = ROLES.reduce((sum, r) => sum + r.pool, 0);
  for (const role of ROLES) {
    console.log(`        ${role.name.padEnd(28)} ${role.pool}  (${role.source})`);
  }

  check(
    "server + worker + one script fit inside the pooler cap",
    total <= POOLER_CAP,
    `${ROLES.map((r) => r.pool).join(" + ")} = ${total} of ${POOLER_CAP}`,
  );

  /*
   * The case that actually broke: two scripts at once. It is not a
   * hypothetical — a pilot and a verify run overlap routinely.
   */
  const twoScripts = total + DEFAULT_SCRIPT_POOL_MAX;
  check(
    "a second concurrent script is reported as over budget",
    twoScripts > POOLER_CAP,
    `${twoScripts} of ${POOLER_CAP} — run scripts one at a time, or lower SCRIPT_DATABASE_POOL_MAX`,
  );

  check(
    "the script default is smaller than the server's",
    DEFAULT_SCRIPT_POOL_MAX < 5,
    `${DEFAULT_SCRIPT_POOL_MAX} < 5: a script is one sequential job, not a request server`,
  );

  /* The resolver's precedence, which is what the workflows rely on. */
  const before = {
    script: process.env.SCRIPT_DATABASE_POOL_MAX,
    db: process.env.DATABASE_POOL_MAX,
  };
  try {
    delete process.env.SCRIPT_DATABASE_POOL_MAX;
    delete process.env.DATABASE_POOL_MAX;
    check(
      "with nothing set, a script takes the conservative default",
      scriptPoolMax() === DEFAULT_SCRIPT_POOL_MAX,
      `${scriptPoolMax()}`,
    );

    process.env.DATABASE_POOL_MAX = "7";
    check(
      "DATABASE_POOL_MAX is honoured when no script-specific value is set",
      scriptPoolMax() === 7,
      `${scriptPoolMax()}`,
    );

    process.env.SCRIPT_DATABASE_POOL_MAX = "2";
    check(
      "SCRIPT_DATABASE_POOL_MAX takes precedence",
      scriptPoolMax() === 2,
      `${scriptPoolMax()}`,
    );

    check(
      "an explicit argument beats both",
      scriptPoolMax(1) === 1,
      `${scriptPoolMax(1)}`,
    );

    process.env.SCRIPT_DATABASE_POOL_MAX = "nonsense";
    check(
      "a malformed value falls back rather than opening an unbounded pool",
      scriptPoolMax() === 7,
      "fell through to DATABASE_POOL_MAX=7",
    );

    process.env.SCRIPT_DATABASE_POOL_MAX = "0";
    check(
      "zero is rejected, not treated as unlimited",
      scriptPoolMax() === 7,
      `${scriptPoolMax()}`,
    );
  } finally {
    if (before.script === undefined) delete process.env.SCRIPT_DATABASE_POOL_MAX;
    else process.env.SCRIPT_DATABASE_POOL_MAX = before.script;
    if (before.db === undefined) delete process.env.DATABASE_POOL_MAX;
    else process.env.DATABASE_POOL_MAX = before.db;
  }
}

/* ========================================================================= */
/* Every script that opens a pool must do it through the shared helper       */
/* ========================================================================= */

function listFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) listFiles(full, out);
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/**
 * Scripts allowed to build their own client, with the reason.
 *
 * Both point at a fake or dead server rather than Supabase, and both
 * already pin `max: 1`. They need the raw constructor precisely because
 * they are testing what the shared helper does.
 */
const OWN_CLIENT_ALLOWED = new Set([
  "verify-db-retry.ts",
  "verify-db-interruption.ts",
]);

function clientOwnership() {
  section("PrismaClient ownership in scripts");

  const files = listFiles("scripts");
  const offenders: string[] = [];

  for (const file of files) {
    const name = file.split(/[\\/]/).pop()!;
    if (OWN_CLIENT_ALLOWED.has(name)) continue;
    if (name === "db.ts") continue; // the helper itself

    const body = readFileSync(file, "utf8");
    // Ignore the explanatory comment in lib/db.ts and anywhere else that
    // merely names the pattern it is warning about.
    const constructs = /^\s*(?:const\s+\w+\s*=\s*)?new PrismaClient\(/m.test(
      body.replace(/^\s*\*.*$/gm, ""),
    );
    if (constructs) offenders.push(name);
  }

  check(
    "no script builds its own PrismaClient outside the shared helper",
    offenders.length === 0,
    offenders.length ? offenders.join(", ") : "all use createScriptPrisma()",
  );

  for (const name of OWN_CLIENT_ALLOWED) {
    const file = files.find((f) => f.endsWith(name));
    const body = file ? readFileSync(file, "utf8") : "";
    check(
      `${name} pins its own pool to one connection`,
      /max:\s*1\b/.test(body),
      file ? "max: 1" : "file not found",
    );
  }
}

/* ========================================================================= */
/* Cache policy                                                              */
/* ========================================================================= */

/**
 * The rule: a route that reads a session, a cookie or a visitor identity
 * must not answer with a publicly cacheable response.
 *
 * Checked by reading the route files rather than by calling them,
 * because the failure is a property of the code, not of one response —
 * and a route that is personalised only for signed-in readers would pass
 * a runtime check made while signed out.
 */
const PERSONAL_READS = [
  "getSessionUser",
  "getViewer",
  "cookies(",
];

function cachePolicy() {
  section("Cache policy on API routes");

  const routes = listFiles("src/app/api").filter((f) => f.endsWith("route.ts"));
  check("API routes found", routes.length > 0, `${routes.length} route file(s)`);

  const leaks: string[] = [];
  const publicRoutes: string[] = [];
  const privateRoutes: string[] = [];

  for (const file of routes) {
    const body = readFileSync(file, "utf8");
    const rel = file.replace(/\\/g, "/").replace("src/app/api/", "");

    const isPublic = /\bpublicJson\s*\(/.test(body);
    const isPrivate = /\bprivateJson\s*\(/.test(body);
    const personal = PERSONAL_READS.filter((token) => body.includes(token));

    if (isPublic) publicRoutes.push(rel);
    if (isPrivate) privateRoutes.push(rel);

    if (isPublic && personal.length > 0) {
      leaks.push(`${rel} (reads ${personal.join(", ")})`);
    }
  }

  check(
    "no publicly cached route reads a session, cookie or visitor identity",
    leaks.length === 0,
    leaks.length ? leaks.join("; ") : `${publicRoutes.length} public route(s) checked`,
  );

  console.log(`        public : ${publicRoutes.join(", ") || "none"}`);
  console.log(`        private: ${privateRoutes.join(", ") || "none"}`);

  /* The endpoints the brief names, each landing where it should. */
  const expectations: [string, "public" | "private", string][] = [
    ["opportunities/route.ts", "public", "catalogue search; no session read"],
    ["sources/route.ts", "public", "source catalogue; no session read"],
    ["stats/route.ts", "private", "returns per-user counts when signed in"],
    [
      "opportunities/highlights/route.ts",
      "private",
      "shelves are shaped by viewer identity",
    ],
    [
      "opportunities/sections/route.ts",
      "private",
      "personalised sections",
    ],
  ];

  /*
   * Matched on the full path under src/app/api, not on a suffix. A
   * suffix match reported `opportunities/route.ts` as both public and
   * private, because `me/opportunities/route.ts` also ends in it.
   */
  for (const [path, want, why] of expectations) {
    const file = routes.find(
      (f) => f.replace(/\\/g, "/").replace(/^.*src\/app\/api\//, "") === path,
    );
    if (!file) {
      check(`${path} exists`, false, "not found");
      continue;
    }
    const body = readFileSync(file, "utf8");
    const isPublic = /\bpublicJson\s*\(/.test(body);
    const isPrivate = /\bprivateJson\s*\(/.test(body);
    check(
      `${path} is ${want}`,
      want === "public" ? isPublic && !isPrivate : isPrivate && !isPublic,
      why,
    );
  }

  /* An error must never be the thing a shared cache remembers. */
  const helper = readFileSync("src/server/http/cache.ts", "utf8");
  check(
    "publicJson sends no-store on a non-2xx",
    /status\s*>=\s*200\s*&&\s*status\s*<\s*300/.test(helper) &&
      /no-store/.test(helper),
    "a cached 500 would outlive the failure that caused it",
  );
}

/* ========================================================================= */
/* Scheduler ownership                                                       */
/* ========================================================================= */

function ownership() {
  section("Scheduler ownership");

  const before = process.env.SCHEDULER_OWNER;
  try {
    delete process.env.SCHEDULER_OWNER;
    check(
      "unset means the worker keeps every scheduler",
      schedulerOwner() === "worker" &&
        DELEGABLE_TASKS.every((t) => workerOwnsTask(t)),
      "an unset variable must not silently stop ingestion",
    );

    process.env.SCHEDULER_OWNER = "actions";
    check(
      "SCHEDULER_OWNER=actions withholds every delegable scheduler",
      DELEGABLE_TASKS.every((t) => !workerOwnsTask(t)),
      DELEGABLE_TASKS.join(", "),
    );
    check(
      "the boot line says so",
      describeOwnership().includes("actions"),
      "ownership must never be a guess when reading a log",
    );

    process.env.SCHEDULER_OWNER = "WORKER";
    check(
      "the value is case-insensitive",
      schedulerOwner() === "worker",
      "SCHEDULER_OWNER=WORKER",
    );

    process.env.SCHEDULER_OWNER = "typo";
    check(
      "an unrecognised value falls back to the worker, not to nothing",
      schedulerOwner() === "worker",
      "a typo must not disable ingestion everywhere at once",
    );

    /*
     * Handing a task over has to REMOVE its schedulers, not just decline
     * to register them: a BullMQ scheduler lives in Redis and keeps
     * firing regardless of who registered it. Thirty were found live
     * after the first version of this switch shipped.
     *
     * Checked statically against the source, so a scheduler key added
     * later under a prefix nothing releases is caught here rather than
     * by noticing every sync ran twice.
     */
    const queueSrc = readFileSync("src/server/queue.ts", "utf8");

    check(
      "handing a task over removes its persisted schedulers",
      /removeJobScheduler\(/.test(queueSrc),
      "skipping registration alone leaves them firing in Redis",
    );

    const declaredPrefixes = [
      ...queueSrc.matchAll(/prefix:\s*"([^"]+)"/g),
    ].map((m) => m[1]);
    check(
      "every delegable task declares a scheduler prefix",
      declaredPrefixes.length === DELEGABLE_TASKS.length,
      `${declaredPrefixes.length} prefix(es) for ${DELEGABLE_TASKS.length} task(s): ${declaredPrefixes.join(", ")}`,
    );

    /*
     * Every scheduler key this file registers must either start with a
     * released prefix, or be a notification key that deliberately stays.
     */
    const keys = [
      ...queueSrc.matchAll(/upsertJobScheduler\(\s*\n?\s*[`"]([^`"$]+)/g),
    ].map((m) => m[1]);
    const notificationKeys = [
      ...queueSrc.matchAll(/key:\s*"([^"]+)"/g),
    ].map((m) => m[1]);

    const unreleased = keys.filter(
      (k) =>
        !declaredPrefixes.some((p) => k.startsWith(p)) &&
        !notificationKeys.includes(k),
    );
    check(
      "no delegable scheduler key falls outside the released prefixes",
      unreleased.length === 0,
      unreleased.length
        ? `orphaned: ${unreleased.join(", ")}`
        : `${keys.length} literal key(s) checked`,
    );

    check(
      "notification schedulers are never released",
      !declaredPrefixes.some((p) =>
        ["notifications:", "alerts:", "matches:", "deadlines:", "followups:"].some(
          (n) => n.startsWith(p) || p.startsWith(n),
        ),
      ),
      "no workflow replaces them; releasing them would silently stop alerts",
    );
  } finally {
    if (before === undefined) delete process.env.SCHEDULER_OWNER;
    else process.env.SCHEDULER_OWNER = before;
  }
}

/* ========================================================================= */
/* Workflows                                                                 */
/* ========================================================================= */

function workflows() {
  section("Scheduled workflows");

  let files: string[] = [];
  try {
    files = readdirSync(".github/workflows").filter((f) => f.endsWith(".yml"));
  } catch {
    check(".github/workflows exists", false, "directory not found");
    return;
  }

  check("workflow files present", files.length > 0, files.join(", "));

  for (const name of files) {
    const body = readFileSync(join(".github/workflows", name), "utf8");

    check(`${name}: has a concurrency group`, /^concurrency:/m.test(body));
    check(`${name}: can be run by hand`, /workflow_dispatch:/.test(body));
    check(`${name}: bounds its run time`, /timeout-minutes:\s*\d+/.test(body));

    /*
     * The schedule must not sit on the hour. GitHub documents that cron
     * is delayed under load, that "high load times include the start of
     * every hour", and that queued jobs may be dropped outright.
     */
    const crons = [...body.matchAll(/cron:\s*"([^"]+)"/g)].map((m) => m[1]);
    for (const cron of crons) {
      const minute = cron.split(/\s+/)[0];
      check(
        `${name}: cron "${cron}" avoids the top of the hour`,
        minute !== "0" && minute !== "*",
        `minute field is ${minute}`,
      );
    }

    /* A secret must be referenced, never echoed. */
    const echoesSecret =
      /echo[^\n]*\$\{\{\s*secrets\./.test(body) ||
      /echo[^\n]*\$(DATABASE_URL|GROQ_API_KEY)\b/.test(body);
    check(`${name}: never echoes a secret`, !echoesSecret);

    /*
     * These workflows drive the engine directly. A REDIS_URL here would
     * enqueue work into a queue with no consumer in the runner.
     */
    check(
      `${name}: does not configure Redis`,
      !/^\s*REDIS_URL:/m.test(body),
      "the CLI path is queue-free by design",
    );
  }
}

/* ========================================================================= */
/* LLM budget admission                                                      */
/* ========================================================================= */

/** `reason` lives only on the denied branch of the union. */
function why(decision: { allowed: boolean; reason?: string }): string {
  return decision.reason ?? "";
}

async function llmBudget() {
  section("LLM budget admission");

  const saved = {
    provider: process.env.LLM_PROVIDER,
    requests: process.env.LLM_DAILY_REQUEST_BUDGET,
    tokens: process.env.LLM_DAILY_TOKEN_BUDGET,
    interval: process.env.LLM_MIN_REQUEST_INTERVAL_MS,
  };

  try {
    process.env.LLM_DAILY_REQUEST_BUDGET = "3";
    process.env.LLM_DAILY_TOKEN_BUDGET = "1000";
    process.env.LLM_MIN_REQUEST_INTERVAL_MS = "0";
    resetLlmConfig();

    const tracker = new MemoryBudgetTracker();

    check(
      "a tracker offers an atomic reservation",
      typeof tracker.reserve === "function",
      "check() alone cannot guard admission",
    );

    /* Three reservations fit; the fourth does not. */
    const claims = [
      await tracker.reserve(),
      await tracker.reserve(),
      await tracker.reserve(),
    ];
    check(
      "reservations are granted up to the daily limit",
      claims.every((c) => c.allowed),
      "3 of 3",
    );

    const overflow = await tracker.reserve();
    check(
      "the request past the limit is refused",
      !overflow.allowed,
      why(overflow),
    );

    check(
      "check() agrees the budget is spent",
      !(await tracker.check()).allowed,
      "no silent disagreement between the two paths",
    );

    /*
     * The double-count this guards against: recording a reserved call
     * must not spend a second request from the allowance.
     */
    const fresh = new MemoryBudgetTracker();
    await fresh.reserve();
    await fresh.record({
      provider: "groq",
      model: "test",
      usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
      latencyMs: 1,
      status: "ok",
      reserved: true,
    });
    const afterReserved = await fresh.status();
    check(
      "a reserved call is counted once, not twice",
      afterReserved.requestsUsed === 1,
      `requestsUsed=${afterReserved.requestsUsed}`,
    );
    check(
      "its tokens are still recorded",
      afterReserved.tokensUsed === 20,
      `tokensUsed=${afterReserved.tokensUsed}`,
    );

    /* The legacy path still counts, so an older caller is not broken. */
    const legacy = new MemoryBudgetTracker();
    await legacy.record({
      provider: "groq",
      model: "test",
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latencyMs: 1,
      status: "ok",
    });
    check(
      "an unreserved record still counts its request",
      (await legacy.status()).requestsUsed === 1,
      "callers that never reserve keep working",
    );

    /* A spent token budget stops admission even with requests to spare. */
    const tokenBound = new MemoryBudgetTracker();
    await tokenBound.record({
      provider: "groq",
      model: "test",
      usage: { promptTokens: 900, completionTokens: 200, totalTokens: 1100 },
      latencyMs: 1,
      status: "ok",
    });
    const denied = await tokenBound.reserve();
    check(
      "the token budget is enforced independently of the request budget",
      !denied.allowed && /token/i.test(why(denied)),
      why(denied),
    );

    /* Rate limiting is honoured by the reservation, not just by check(). */
    const limited = new MemoryBudgetTracker();
    await limited.noteRateLimit(60_000);
    const blocked = await limited.reserve();
    check(
      "a provider rate limit blocks reservation",
      !blocked.allowed && /rate limit/i.test(why(blocked)),
      why(blocked),
    );

    /* Deterministic extraction must not depend on any of this. */
    process.env.LLM_PROVIDER = "";
    resetLlmConfig();
    check(
      "with no provider configured the pipeline is rules-only",
      getLlmConfig().enabled === false &&
        getLlmConfig().provider === "rules-only",
      "extraction never depends on a model being reachable",
    );

    process.env.LLM_PROVIDER = "openai";
    resetLlmConfig();
    check(
      "a paid provider is a hard configuration error, not a fallback",
      getLlmConfig().errors.some((e) => /paid provider/i.test(e)),
      "a typo must never start billing",
    );
  } finally {
    for (const [key, value] of [
      ["LLM_PROVIDER", saved.provider],
      ["LLM_DAILY_REQUEST_BUDGET", saved.requests],
      ["LLM_DAILY_TOKEN_BUDGET", saved.tokens],
      ["LLM_MIN_REQUEST_INTERVAL_MS", saved.interval],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetLlmConfig();
  }
}

/* ========================================================================= */

async function main() {
  console.log("Free-tier invariants\n" + "=".repeat(70));

  budgets();
  clientOwnership();
  cachePolicy();
  ownership();
  workflows();
  await llmBudget();

  console.log(`\n${"=".repeat(70)}`);
  console.log(`${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
