/**
 * Sign-up: throttling, retry behaviour, and the rules the form promises.
 *
 *     npm run verify:signup                     # offline checks only
 *     APP_URL=http://localhost:3000 npm run verify:signup   # plus live HTTP
 *
 * ## What this is for
 *
 * A live usability test on 2026-12-22 failed for three of five testers.
 * All three were refused by the sign-up throttle, saw a hardcoded "try
 * again in an hour", and had no way forward. The checks here pin every
 * part of that:
 *
 *  - the ceiling is one a shared network can live with, and recovery is
 *    minutes rather than an hour;
 *  - the server states a retry time, and the client reads the real one
 *    rather than inventing a number;
 *  - the password rules the form shows are the rules the server enforces;
 *  - a second legitimate user behind the same address is not locked out
 *    by the first.
 *
 * The HTTP half needs a running server and is skipped — loudly, and
 * counted as skipped rather than passed — when there is not one.
 */
import "dotenv/config";

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { getIPFromHeader } from "@better-auth/core/utils/ip";

import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_RULES,
  passwordError,
  passwordIsValid,
} from "../src/lib/password-rules";
import { formatWait, retryAfterSeconds } from "../src/lib/auth-client";

const APP_URL = process.env.APP_URL ?? "";

let passed = 0;
let failed = 0;
const skipped: string[] = [];

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function skip(label: string, why: string) {
  skipped.push(label);
  console.log(`  SKIP  ${label} — ${why}`);
}

function section(title: string) {
  console.log(`\n${title}`);
}

/** A `Response` carrying only the headers a test cares about. */
function withHeaders(headers: Record<string, string>): Response {
  return new Response(null, { status: 429, headers });
}

/* ------------------------------------------------------------------ */

function retryParsing() {
  section("Reading the server's retry time");

  check(
    "Better Auth's X-Retry-After is read",
    retryAfterSeconds(withHeaders({ "X-Retry-After": "420" })) === 420,
    "this is the header the installed version actually sends",
  );
  check(
    "the standard Retry-After is read too",
    retryAfterSeconds(withHeaders({ "Retry-After": "90" })) === 90,
    "the app's own limiter sends this one",
  );
  check(
    "X-Retry-After wins when both are present",
    retryAfterSeconds(
      withHeaders({ "X-Retry-After": "30", "Retry-After": "900" }),
    ) === 30,
  );

  /*
   * Every one of these must be null, not a number. A form that cannot
   * learn the wait is required to say so; inventing a countdown is the
   * bug this replaces, only with a different number.
   */
  check(
    "no header at all yields null, not a guess",
    retryAfterSeconds(withHeaders({})) === null,
  );
  check("a null response yields null", retryAfterSeconds(null) === null);
  check(
    "a non-numeric header yields null",
    retryAfterSeconds(withHeaders({ "X-Retry-After": "later" })) === null,
  );
  check(
    "an empty header yields null",
    retryAfterSeconds(withHeaders({ "X-Retry-After": "" })) === null,
  );
  check(
    "zero and negative yield null rather than a finished countdown",
    retryAfterSeconds(withHeaders({ "X-Retry-After": "0" })) === null &&
      retryAfterSeconds(withHeaders({ "X-Retry-After": "-5" })) === null,
  );
  check(
    "an absurd duration is refused rather than counted down",
    retryAfterSeconds(withHeaders({ "X-Retry-After": "999999999" })) === null,
    "a countdown from eleven days is worse than none",
  );
  check(
    "a fractional duration rounds up, never down to zero",
    retryAfterSeconds(withHeaders({ "X-Retry-After": "0.4" })) === 1,
  );

  section("Stating the wait");
  check("seconds are pluralised", formatWait(1) === "1 second", formatWait(1));
  check("plural seconds", formatWait(45) === "45 seconds", formatWait(45));
  check("a whole minute drops the seconds", formatWait(60) === "1 minute");
  check(
    "minutes and seconds are both named",
    formatWait(65) === "1 minute 5 seconds",
    formatWait(65),
  );
  check(
    "ten minutes reads as minutes",
    formatWait(600) === "10 minutes",
    formatWait(600),
  );
  check(
    "no wait is ever described as 'a moment'",
    ![1, 59, 60, 65, 600, 3600].some((s) => /moment|while|bit/.test(formatWait(s))),
  );
}

/* ------------------------------------------------------------------ */

function passwordRules() {
  section("The form promises exactly what the server enforces");

  check(
    "there are only length rules",
    PASSWORD_RULES.length === 2,
    PASSWORD_RULES.map((r) => r.id).join(", "),
  );

  /*
   * The brief this was written against is explicit: do not invent
   * uppercase, digit or symbol requirements. Better Auth checks
   * minPasswordLength and maxPasswordLength and nothing else, so a
   * checklist row for anything else would be a rule the user must
   * satisfy and the server does not enforce.
   */
  const invented = PASSWORD_RULES.filter(
    (r) => !r.test("aaaaaaaaaa") && r.id !== "max",
  );
  check(
    "no rule rejects a password the server would accept",
    invented.length === 0,
    invented.map((r) => r.label).join(", ") || "none invented",
  );

  check(
    `${PASSWORD_MIN_LENGTH - 1} characters is refused`,
    !passwordIsValid("a".repeat(PASSWORD_MIN_LENGTH - 1)),
  );
  check(
    `${PASSWORD_MIN_LENGTH} characters is accepted`,
    passwordIsValid("a".repeat(PASSWORD_MIN_LENGTH)),
  );
  check(
    `${PASSWORD_MAX_LENGTH} characters is accepted`,
    passwordIsValid("a".repeat(PASSWORD_MAX_LENGTH)),
  );
  check(
    `${PASSWORD_MAX_LENGTH + 1} characters is refused`,
    !passwordIsValid("a".repeat(PASSWORD_MAX_LENGTH + 1)),
  );
  check(
    "a long passphrase with spaces is accepted",
    passwordIsValid("correct horse battery staple"),
    "spaces are not a requirement, and not a disqualifier either",
  );
  check(
    "an all-lowercase password of the right length is accepted",
    passwordIsValid("abcdefgh"),
    "no uppercase requirement is invented",
  );

  check(
    "the short-password error names the real minimum",
    passwordError("abc")?.includes(String(PASSWORD_MIN_LENGTH)) === true,
    passwordError("abc") ?? "",
  );
  check(
    "a valid password produces no error",
    passwordError("abcdefgh") === null,
  );

  /*
   * The whole point of the shared module. If these ever disagree the
   * form tells the user one thing and the server does another, which is
   * the failure mode that makes a correct password look broken.
   */
  check(
    "every rule's own test agrees with passwordIsValid",
    ["", "a", "abcdefg", "abcdefgh", "a".repeat(129)].every(
      (p) => PASSWORD_RULES.every((r) => r.test(p)) === passwordIsValid(p),
    ),
  );
}

/* ------------------------------------------------------------------ */

function limitConfiguration() {
  section("The configured ceiling");

  /*
   * Read the same way the server reads it, rather than importing the
   * auth module — which is `server-only` and would pull a Prisma client
   * and a live database connection into a test that needs neither.
   */
  const window = Number(process.env.AUTH_SIGNUP_WINDOW ?? 600);
  const max = Number(process.env.AUTH_SIGNUP_MAX ?? 10);

  check(
    "a refused user waits minutes, not an hour",
    window <= 900,
    `window ${window}s`,
  );
  check(
    "a small group on one network fits inside the window",
    max >= 10,
    `max ${max} per window`,
  );
  check(
    "throttling is still on — the ceiling is finite and low",
    Number.isFinite(max) && max <= 200,
    `${((max / window) * 3600).toFixed(0)} sign-ups/hour/IP sustained`,
  );
  check(
    "it is tighter than Better Auth's own default for this path",
    (max / window) * 3600 < (3 / 10) * 3600,
    "the library default is 3 per 10s = 1,080/hour",
  );
}

/* ------------------------------------------------------------------ */

/**
 * How the rate-limit bucket is chosen, and what happens when it cannot be.
 *
 * Better Auth keys on `createRateLimitKey(ip, path)`. When no client IP
 * can be resolved it substitutes the literal `no-trusted-ip`, which means
 * every caller on the internet shares one bucket for that path — ten
 * sign-ups per ten minutes *globally*. That is the single worst failure
 * mode this limiter has, so the conditions that produce it are pinned
 * here rather than left to be discovered in production.
 *
 * These call Better Auth's own resolver, so they test the library's real
 * behaviour rather than a restatement of it.
 */
function trustedIpHandling() {
  section("Choosing the rate-limit bucket");

  check(
    "one forwarded IP resolves to that IP",
    getIPFromHeader("203.0.113.5", {}) === "203.0.113.5",
    "the ordinary case: one proxy, one address",
  );

  /*
   * The security property. A forwarded header is client-supplied, so the
   * leftmost entry is whatever the caller typed. Better Auth refuses to
   * read a chain it cannot verify rather than trusting its first hop —
   * which is what stops somebody prepending an address to choose a
   * bucket, or to borrow somebody else's.
   */
  check(
    "a multi-entry header is not trusted at all",
    getIPFromHeader("203.0.113.5, 198.51.100.9", {}) === null &&
      getIPFromHeader("1.1.1.1, 2.2.2.2, 3.3.3.3", {}) === null,
    "the leftmost entry is attacker-controlled and is never read",
  );
  check(
    "a malformed value is not trusted",
    getIPFromHeader("not-an-ip", {}) === null &&
      getIPFromHeader("", {}) === null,
  );

  check(
    "IPv6 is normalised to a /64",
    getIPFromHeader("2401:4900:1c00:abcd:1:2:3:4", {}) ===
      "2401:4900:1c00:abcd:0000:0000:0000:0000",
    "one prefix is one bucket, so a rotating suffix cannot mint fresh quota",
  );

  /*
   * The configuration that removes the fallback. With the proxy's own
   * range declared, the chain is walked from the right to the first hop
   * that is not ours, and the result is a real client address. This is
   * the fix to apply if this app ever runs behind something other than
   * Vercel — it is asserted here so the mechanism is known to work
   * before it is needed.
   */
  check(
    "declaring trustedProxies makes a chain readable",
    getIPFromHeader("203.0.113.5, 198.51.100.9", {
      trustedProxies: ["198.51.100.0/24"],
    }) === "203.0.113.5",
  );

  /*
   * Current posture, stated rather than assumed. No trustedProxies are
   * configured, which is correct *only* because Vercel replaces
   * `x-forwarded-for` with a single verified client address before the
   * function sees it. Verified against the live deployment on
   * 2026-12-22: requests sent with no header, with one spoofed entry and
   * with two spoofed entries all landed on the same real-IP bucket, and
   * no `no-trusted-ip` row was created.
   */
  const authConfig = readFileSync(
    join(process.cwd(), "src", "server", "auth", "index.ts"),
    "utf8",
  );
  check(
    "the app declares no trustedProxies",
    !/trustedProxies/.test(authConfig),
    "safe on Vercel, which overwrites the header; revisit before moving off it",
  );
  check(
    "and does not disable IP tracking, which would force the shared bucket",
    !/disableIpTracking/.test(authConfig),
  );
}

interface Attempt {
  status: number;
  retryAfter: number | null;
  code?: string;
}

/**
 * One sign-up attempt, optionally from a stated network.
 *
 * `network` sets a single-value `x-forwarded-for`, which is how the
 * rate-limit bucket is chosen: Better Auth keys on the resolved client IP
 * and the path. That is what makes the shared-NAT case testable at all —
 * two users on one address versus two users on two.
 *
 * This is a local-only lever, not a way around the limit in production.
 * Better Auth only trusts a forwarded header holding exactly one address
 * when no `trustedProxies` are configured, and Vercel's edge overwrites
 * the header with the real client IP before the function sees it —
 * verified against the live deployment on 2026-12-22, where two requests
 * with different spoofed values both landed in the same real-IP bucket.
 */
async function signUp(
  email: string,
  password = "verify-signup-pass",
  network?: string,
): Promise<Attempt> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    origin: APP_URL,
  };
  if (network) headers["x-forwarded-for"] = network;

  const response = await fetch(`${APP_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Verify Signup", email, password }),
  });
  const body = (await response.json().catch(() => ({}))) as { code?: string };
  return {
    status: response.status,
    retryAfter: retryAfterSeconds(response),
    code: body.code,
  };
}

async function liveHttp() {
  section("Live sign-up behaviour");

  if (!APP_URL) {
    skip(
      "every HTTP check",
      "APP_URL is not set — start a server and re-run with APP_URL=http://localhost:3000",
    );
    return;
  }

  try {
    await fetch(`${APP_URL}/api/auth/get-session`, {
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    skip("every HTTP check", `nothing is answering at ${APP_URL}`);
    return;
  }

  const run = Date.now();
  const address = (tag: string) => `verify-signup-${run}-${tag}@example.invalid`;

  /*
   * Documentation ranges (RFC 5737), and a different one per run so a
   * re-run never inherits the previous run's exhausted bucket.
   */
  const office = `198.51.100.${(run % 200) + 1}`;
  const elsewhere = `203.0.113.${(run % 200) + 1}`;

  /* -- Distinct failures stay distinct ------------------------------- */

  const badEmail = await signUp("not-an-email", undefined, office);
  check(
    "an invalid email is refused with its own status, not a 429",
    badEmail.status >= 400 && badEmail.status < 500 && badEmail.status !== 429,
    `HTTP ${badEmail.status}${badEmail.code ? ` ${badEmail.code}` : ""}`,
  );

  // Refused before any row is written, so this costs nothing in the
  // database even though the address is new.
  const shortPassword = await signUp(address("short-password"), "abc", office);
  check(
    "a too-short password is refused distinctly from throttling",
    shortPassword.status !== 429 && shortPassword.status >= 400,
    `HTTP ${shortPassword.status}${shortPassword.code ? ` ${shortPassword.code}` : ""}`,
  );

  /* -- Two legitimate users, one address ----------------------------- */

  const first = await signUp(address("a"), undefined, office);
  check(
    "the first user on this address can sign up",
    first.status < 400,
    `HTTP ${first.status}${first.code ? ` ${first.code}` : ""}`,
  );

  const second = await signUp(address("b"), undefined, office);
  check(
    "a second legitimate user behind the same IP is not locked out",
    second.status !== 429 && second.status < 400,
    `HTTP ${second.status} — this is the shared-NAT case the fix is for`,
  );

  const duplicate = await signUp(address("a"), undefined, office);
  check(
    "signing up twice with the same email is an 'exists' error, not a 429",
    duplicate.status !== 429,
    `HTTP ${duplicate.status}${duplicate.code ? ` ${duplicate.code}` : ""}`,
  );

  /* -- The ceiling, and what it says when reached -------------------- */

  /*
   * The burst reuses an address that already exists.
   *
   * Better Auth checks the rate limit in the request phase, before the
   * handler runs, so a duplicate sign-up consumes the bucket exactly
   * like a new one — and creates no row. That matters because this suite
   * points at whatever DATABASE_URL names, which on this project is the
   * production database: filling it with twenty throwaway accounts to
   * observe one 429 is not a trade worth making. Two rows are created in
   * total, both at @example.invalid, and both are reported at the end.
   */
  let limited: Attempt | null = null;
  let allowed = 0;
  // Bounded so a generous ceiling cannot turn this into an endless loop.
  for (let i = 0; i < 40 && limited === null; i++) {
    const attempt = await signUp(address("a"), undefined, office);
    if (attempt.status === 429) limited = attempt;
    else allowed++;
  }

  if (limited === null) {
    skip(
      "the 429 path",
      `40 sign-ups were all accepted — AUTH_SIGNUP_MAX is set higher than this test probes`,
    );
  } else {
    check(
      "the limit is eventually enforced — throttling is not off",
      true,
      `${allowed} accepted before the first 429`,
    );
    check(
      "the 429 carries a machine-readable retry time",
      limited.retryAfter !== null,
      limited.retryAfter === null
        ? "no X-Retry-After header — the form would have to say so instead of counting down"
        : `${limited.retryAfter}s`,
    );
    check(
      "the retry time is a real wait, not a placeholder",
      limited.retryAfter !== null &&
        limited.retryAfter > 0 &&
        limited.retryAfter <= 900,
      `${limited.retryAfter}s`,
    );

    /*
     * The fixed window is anchored to the last *allowed* request, so a
     * refused attempt must not push the deadline out. If it did, a user
     * pressing the button again would extend their own lockout — and
     * pressing the button again is exactly what a blocked user does.
     */
    const again = await signUp(address("a"), undefined, office);
    check(
      "retrying while throttled does not extend the cooldown",
      again.retryAfter !== null &&
        limited.retryAfter !== null &&
        again.retryAfter <= limited.retryAfter,
      `${limited.retryAfter}s then ${again.retryAfter}s`,
    );

    /*
     * The counterpart to the shared-NAT case: one network exhausting its
     * allowance must not spend anybody else's. If this ever fails, the
     * server has fallen back to a single global bucket — which is what
     * Better Auth does when it cannot resolve a client IP at all, and
     * would lock out every user on the internet at once.
     */
    const other = await signUp(address("other-network"), undefined, elsewhere);
    check(
      "a different network is unaffected by this one's cooldown",
      other.status !== 429,
      `HTTP ${other.status} from a second address — the bucket is per-network, not global`,
    );
  }
}

/* ------------------------------------------------------------------ */

async function main() {
  console.log("Sign-up throttling, retry behaviour and password rules");

  retryParsing();
  passwordRules();
  limitConfiguration();
  trustedIpHandling();
  await liveHttp();

  if (APP_URL) {
    console.log(
      "\nAccounts created by this run: three, all @example.invalid " +
        "(…-a@, …-b@ and …-other-network@). Nothing else was written.\n" +
        "\nTo see them — and every other account a suite has left behind —\n" +
        "with the content checks that decide whether each is safe to drop:\n" +
        "  npx tsx --conditions=react-server scripts/diagnostics/test-accounts.ts\n" +
        "\nThat prints a DELETE listing explicit ids. Prefer it to a LIKE\n" +
        "pattern: a pattern cannot tell a throwaway apart from an account\n" +
        "someone actually used, and the table is \"User\", capitalised and\n" +
        "quoted — an unquoted `user` resolves to the SQL keyword instead.",
    );
  }

  console.log(
    `\n${passed} passed, ${failed} failed${
      skipped.length > 0 ? `, ${skipped.length} skipped` : ""
    }`,
  );
  if (skipped.length > 0) {
    console.log(`Skipped: ${skipped.join("; ")}`);
  }
  if (failed > 0) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
