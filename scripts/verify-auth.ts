/**
 * Authentication and per-user data isolation, over real HTTP.
 *
 * Every check here runs against a running server, a real Postgres and real
 * session cookies. Nothing is stubbed, because the things worth testing in
 * an auth system are precisely the things a stub gets wrong: whether the
 * cookie is actually HttpOnly, whether a second user can read the first
 * user's rows, whether a logged-out request is really refused.
 *
 * The one flow that cannot be fully exercised is email delivery — this build
 * prints verification and reset links to the server log instead of sending
 * them. The suite therefore tests everything up to and including token
 * issuance, and says plainly which step it could not drive.
 *
 * Requires a running server (`npm run build && npm start`).
 *
 *   npm run verify:auth
 */

import { readFileSync } from "node:fs";

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";

/**
 * Where the server writes its log.
 *
 * This build prints verification and reset links instead of emailing them,
 * so pointing the suite at the log turns two otherwise-unverifiable flows
 * into real end-to-end tests: request the link, read it, follow it, confirm
 * the effect. Without it those two steps are honestly reported as skipped
 * rather than quietly assumed to work.
 */
const LOG_FILE = process.env.AUTH_LOG_FILE;

/** The most recent link printed for an address, matching a path fragment. */
function linkFromLog(email: string, fragment: string): string | null {
  if (!LOG_FILE) return null;

  let text: string;
  try {
    text = readFileSync(LOG_FILE, "utf8");
  } catch {
    return null;
  }

  // Walk backwards so a repeat request wins over an earlier one.
  const blocks = text.split("EMAIL NOT SENT").reverse();
  for (const block of blocks) {
    if (!block.includes(email)) continue;
    // Split on whitespace and take the URL token outright. A regex built by
    // string concatenation is one backslash away from silently matching
    // nothing, which is exactly how this check first failed.
    const token = block
      .split(/\s+/)
      .find((word) => word.startsWith("http") && word.includes(fragment));
    if (token) return token;
  }
  return null;
}

let failures = 0;
let checks = 0;
const skipped: string[] = [];

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

function check(name: string, condition: boolean, detail = "") {
  checks++;
  if (condition) {
    console.log(
      `  ${GREEN}✓${RESET} ${name}${detail ? `  ${DIM}${detail}${RESET}` : ""}`,
    );
  } else {
    failures++;
    console.log(
      `  ${RED}✗${RESET} ${name}${detail ? `  ${DIM}${detail}${RESET}` : ""}`,
    );
  }
}

function skip(name: string, why: string) {
  skipped.push(name);
  console.log(`  ${YELLOW}−${RESET} ${name}  ${DIM}${why}${RESET}`);
}

function step(title: string) {
  console.log(`\n${BOLD}${title}${RESET}`);
}

/* -------------------------------------------------------------------------- */

interface Reply {
  status: number;
  body: Record<string, never>;
  setCookie: string[];
}

/** A browser: one cookie jar, carried across every request. */
class Client {
  private cookies = new Map<string, string>();
  readonly label: string;

  constructor(label: string) {
    this.label = label;
  }

  private store(raw: string[]) {
    for (const line of raw) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      if (i > 0) this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  get cookieNames(): string[] {
    return [...this.cookies.keys()];
  }

  clearCookies() {
    this.cookies.clear();
  }

  /** Overwrites a cookie's value, to simulate a tampered or stale token. */
  setCookie(name: string, value: string) {
    this.cookies.set(name, value);
  }

  getCookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  async request(
    path: string,
    init: RequestInit = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = {
      accept: "application/json",
      // Browsers send Origin on same-origin state-changing requests, and
      // Better Auth refuses the request without it. Sending it here is what
      // makes this client behave like a browser rather than a bare script.
      origin: APP_URL,
      ...((init.headers as Record<string, string>) ?? {}),
    };
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies]
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    }
    if (init.body) headers["content-type"] = "application/json";

    const response = await fetch(`${APP_URL}${path}`, {
      ...init,
      headers,
      redirect: "manual",
    });

    const setCookie = response.headers.getSetCookie?.() ?? [];
    this.store(setCookie);

    const text = await response.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text.slice(0, 160) };
    }

    return { status: response.status, body: body as Record<string, never>, setCookie };
  }

  get = (p: string) => this.request(p);
  post = (p: string, b: unknown) =>
    this.request(p, { method: "POST", body: JSON.stringify(b) });
  patch = (p: string, b: unknown) =>
    this.request(p, { method: "PATCH", body: JSON.stringify(b) });
  del = (p: string) => this.request(p, { method: "DELETE" });
}

/** Unique per run, so repeat runs never collide on the unique email index. */
const stamp = Date.now();
const userA = {
  name: "Ada Lovelace",
  email: `ada-${stamp}@example.test`,
  password: "analytical engine 1843",
};
const userB = {
  name: "Grace Hopper",
  email: `grace-${stamp}@example.test`,
  password: "nanoseconds and compilers",
};

async function main() {
  console.log(`${BOLD}Authentication${RESET}  ${DIM}${APP_URL}${RESET}`);

  const a = new Client("A");
  const b = new Client("B");
  const anon = new Client("anon");

  /* ---------------------------------------------------------------- 1 --- */
  step("1. Sign up");

  const signUp = await a.post("/api/auth/sign-up/email", userA);
  check("sign-up succeeded", signUp.status === 200, `HTTP ${signUp.status}`);
  check(
    "the new account comes back",
    (signUp.body as unknown as { user?: { email: string } }).user?.email ===
      userA.email,
  );
  check(
    "a new account starts unverified",
    (signUp.body as unknown as { user?: { emailVerified: boolean } }).user
      ?.emailVerified === false,
  );

  const sessionCookie = signUp.setCookie.find((c) =>
    c.includes("session_token"),
  );
  check("a session cookie was set", Boolean(sessionCookie));
  check(
    "the session cookie is HttpOnly",
    /HttpOnly/i.test(sessionCookie ?? ""),
    "unreadable from JavaScript",
  );
  check(
    "the session cookie is SameSite=Lax",
    /SameSite=Lax/i.test(sessionCookie ?? ""),
  );
  /*
   * A dev server speaks http, so a Secure cookie would never come back
   * and the browser would discard it if it did. The assertion therefore
   * has to follow the build: require Secure in production, and require
   * its *absence* in development rather than asserting a property the
   * environment cannot have. Previously this asserted Secure
   * unconditionally while printing "dev build — expected off" beside the
   * failure, so it failed every local run for a reason it already knew.
   */
  const isDev = process.env.NODE_ENV !== "production";
  check(
    isDev
      ? "the session cookie is not Secure on an http dev server"
      : "the session cookie is Secure in a production build",
    isDev ? !/Secure/i.test(sessionCookie ?? "") : /Secure/i.test(sessionCookie ?? ""),
    isDev ? "set Secure only when the app is served over https" : "",
  );
  check(
    "no password is echoed back anywhere in the response",
    !JSON.stringify(signUp.body).toLowerCase().includes("password"),
  );

  /* ---------------------------------------------------------------- 2 --- */
  step("2. Duplicate email");

  const duplicate = await new Client("dup").post("/api/auth/sign-up/email", {
    ...userA,
    name: "Impostor",
    password: "a completely different one",
  });
  check(
    "a second sign-up with the same email is refused",
    duplicate.status >= 400,
    `HTTP ${duplicate.status}`,
  );
  check(
    "the refusal names the cause",
    String((duplicate.body as unknown as { code?: string }).code ?? "").includes(
      "USER_ALREADY_EXISTS",
    ),
  );

  /* ---------------------------------------------------------------- 3 --- */
  step("3. Sign in");

  const wrong = await new Client("wrong").post("/api/auth/sign-in/email", {
    email: userA.email,
    password: "not the password",
  });
  check("a wrong password is rejected", wrong.status === 401, `HTTP ${wrong.status}`);
  check(
    "no session cookie is issued on failure",
    !wrong.setCookie.some((c) => c.includes("session_token")),
  );

  const unknown = await new Client("unknown").post("/api/auth/sign-in/email", {
    email: `nobody-${stamp}@example.test`,
    password: "whatever",
  });
  check(
    "an unknown account gives the same answer as a wrong password",
    unknown.status === wrong.status &&
      (unknown.body as unknown as { code?: string }).code ===
        (wrong.body as unknown as { code?: string }).code,
    "no account enumeration",
  );

  const signIn = await a.post("/api/auth/sign-in/email", {
    email: userA.email,
    password: userA.password,
  });
  check(
    "the right password is accepted",
    signIn.status === 200,
    `HTTP ${signIn.status}`,
  );

  /* ---------------------------------------------------------------- 4 --- */
  step("4. Session persistence");

  const session = await a.get("/api/auth/get-session");
  const sessionBody = session.body as unknown as {
    user?: { id: string; email: string };
  };
  check("the session resolves from the cookie alone", session.status === 200);
  check("it identifies the right account", sessionBody.user?.email === userA.email);

  const userAId = sessionBody.user?.id ?? "";
  check("the session carries a user id", userAId.length > 0);

  // A fresh client object with the same cookie: what a page reload does.
  const reloaded = new Client("reload");
  const token = a.getCookie("__Secure-better-auth.session_token") ??
    a.getCookie("better-auth.session_token");
  if (token) {
    reloaded.setCookie(
      a.getCookie("__Secure-better-auth.session_token")
        ? "__Secure-better-auth.session_token"
        : "better-auth.session_token",
      token,
    );
    const afterReload = await reloaded.get("/api/auth/get-session");
    check(
      "the session survives a reload",
      (afterReload.body as unknown as { user?: { email: string } }).user
        ?.email === userA.email,
    );
  } else {
    check("the session survives a reload", false, "no token cookie found");
  }

  /* ---------------------------------------------------------------- 5 --- */
  step("5. Protected APIs refuse anonymous requests");

  for (const [name, path] of [
    ["shortlist", "/api/saved"],
    ["tracker", "/api/applications"],
    ["profile", "/api/me"],
    ["alerts", "/api/alerts"],
  ] as const) {
    const reply = await anon.get(path);
    check(
      `GET ${path} is 401 without a session`,
      reply.status === 401,
      `HTTP ${reply.status}`,
    );
    void name;
  }

  const anonWrite = await anon.post("/api/saved", { opportunityId: "anything" });
  check(
    "POST /api/saved is 401 without a session",
    anonWrite.status === 401,
    `HTTP ${anonWrite.status}`,
  );

  const publicSearch = await anon.get("/api/opportunities?limit=3");
  check(
    "but job search stays public",
    publicSearch.status === 200,
    "browsing needs no account",
  );

  const publicStats = await anon.get("/api/stats");
  check(
    "public stats omit per-user figures",
    publicStats.status === 200 &&
      (publicStats.body as unknown as { user: unknown }).user === null,
  );

  /* ---------------------------------------------------------------- 6 --- */
  step("6. Cross-site request forgery");

  // A form posted from another site carries that site's Origin, or none at
  // all when it is a plain HTML form. Both must be refused, or a malicious
  // page could sign a visitor into an account it controls.
  const noOrigin = await fetch(`${APP_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: `csrf-${stamp}@example.test`,
      password: "a password for the csrf probe",
      name: "CSRF Probe",
    }),
    redirect: "manual",
  });
  check(
    "a request with no Origin is refused",
    noOrigin.status === 403,
    `HTTP ${noOrigin.status}`,
  );

  const foreignOrigin = await fetch(`${APP_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://attacker.example",
    },
    body: JSON.stringify({
      email: `csrf2-${stamp}@example.test`,
      password: "a password for the csrf probe",
      name: "CSRF Probe 2",
    }),
    redirect: "manual",
  });
  check(
    "a request from another origin is refused",
    foreignOrigin.status === 403,
    `HTTP ${foreignOrigin.status}`,
  );

  /* ---------------------------------------------------------------- 6b -- */
  step("6b. A forged session is rejected");

  const forged = new Client("forged");
  forged.setCookie(
    "__Secure-better-auth.session_token",
    "totally-made-up-token.and-a-fake-signature",
  );
  forged.setCookie(
    "better-auth.session_token",
    "totally-made-up-token.and-a-fake-signature",
  );

  const forgedReply = await forged.get("/api/saved");
  check(
    "an invented session token gets 401",
    forgedReply.status === 401,
    "signature is verified, not just presence",
  );

  /* ---------------------------------------------------------------- 7 --- */
  step("7. Onboarding");

  const beforeOnboarding = await a.get("/api/me");
  const profileBody = beforeOnboarding.body as unknown as {
    profile: { gradYear: number | null; cgpa: number | null; name: string };
    needsOnboarding: boolean;
  };

  check("the profile loads for its owner", beforeOnboarding.status === 200);
  check("a new account needs onboarding", profileBody.needsOnboarding === true);
  check(
    "unset academic fields are null, not zero",
    profileBody.profile.gradYear === null && profileBody.profile.cgpa === null,
    "an unknown CGPA must never satisfy a minimum",
  );

  const onboarded = await a.patch("/api/me", {
    name: userA.name,
    college: "Imperial College",
    gradYear: 2027,
    degree: "B.Tech",
    branch: "CSE",
    cgpa: 8.4,
    backlogs: 0,
    skills: ["Python", "SQL"],
    preferredTypes: ["INTERNSHIP"],
    preferredModes: ["REMOTE"],
    preferredRoles: ["ENGINEERING"],
    preferredLocations: ["Bengaluru"],
    expectedStipend: 40000,
    completeOnboarding: true,
  });

  const onboardedBody = onboarded.body as unknown as {
    profile: {
      gradYear: number | null;
      cgpa: number | null;
      preferredRoles: string[];
      skills: string[];
    };
    needsOnboarding: boolean;
  };

  check("onboarding saves", onboarded.status === 200);
  check("onboarding is marked complete", onboardedBody.needsOnboarding === false);
  check("the graduation year persisted", onboardedBody.profile.gradYear === 2027);
  check("the CGPA persisted", onboardedBody.profile.cgpa === 8.4);
  check(
    "enum preferences persisted",
    onboardedBody.profile.preferredRoles.includes("ENGINEERING"),
  );

  /* ---------------------------------------------------------------- 8 --- */
  step("8. Server-side validation");

  const rejected = await a.patch("/api/me", {
    gradYear: 1492,
    cgpa: 94,
    backlogs: -3,
    preferredRoles: ["WIZARDRY", "ENGINEERING"],
    links: [{ label: "bad", url: "javascript:alert(1)" }],
  });
  const rejectedBody = rejected.body as unknown as {
    profile: {
      gradYear: number | null;
      cgpa: number | null;
      backlogs: number | null;
      preferredRoles: string[];
      links: unknown[];
    };
  };

  check("an out-of-range graduation year is dropped", rejectedBody.profile.gradYear === null);
  check("a CGPA above 10 is dropped", rejectedBody.profile.cgpa === null);
  check("a negative backlog count is dropped", rejectedBody.profile.backlogs === null);
  check(
    "an unknown enum value is dropped, valid ones kept",
    !rejectedBody.profile.preferredRoles.includes("WIZARDRY") &&
      rejectedBody.profile.preferredRoles.includes("ENGINEERING"),
  );
  check(
    "a javascript: link is refused",
    rejectedBody.profile.links.length === 0,
    "only http(s) accepted",
  );

  // Put the real values back for the isolation checks below.
  await a.patch("/api/me", { gradYear: 2027, cgpa: 8.4, backlogs: 0 });

  /* ---------------------------------------------------------------- 9 --- */
  step("9. Cross-user isolation");

  const signUpB = await b.post("/api/auth/sign-up/email", userB);
  check("a second account can be created", signUpB.status === 200);

  const jobs = await anon.get("/api/opportunities?limit=2");
  const items = (jobs.body as unknown as { items: { id: string }[] }).items;

  if (items.length === 0) {
    skip("saved-job isolation", "the catalog is empty — run `npm run ingest`");
    skip("application isolation", "the catalog is empty");
    skip("cross-user row access", "the catalog is empty");
  } else {
    const jobId = items[0].id;

    await a.post("/api/saved", { opportunityId: jobId });
    const trackedA = await a.post("/api/applications", {
      opportunityId: jobId,
      stage: "interested",
    });
    const applicationId = (trackedA.body as unknown as { id: string }).id;

    const savedB = await b.get("/api/saved");
    const boardB = await b.get("/api/applications");

    check(
      "B cannot see A's saved jobs",
      (savedB.body as unknown as { total: number }).total === 0,
    );
    check(
      "B cannot see A's applications",
      (boardB.body as unknown as { total: number }).total === 0,
    );

    // The core authorisation check: B addresses A's row by its real id.
    const stolenPatch = await b.patch(`/api/applications/${applicationId}`, {
      stage: "offer",
      note: "written by B",
    });
    check(
      "B cannot edit A's application by guessing its id",
      stolenPatch.status === 404,
      `HTTP ${stolenPatch.status} — scoped by userId, not just id`,
    );

    const stolenDelete = await b.del(`/api/applications/${applicationId}`);
    const stillThere = await a.get("/api/applications");
    const aRow = (
      stillThere.body as unknown as {
        items: { id: string; stage: string; note: string }[];
      }
    ).items.find((i) => i.id === applicationId);

    check(
      "B's delete does not remove A's row",
      Boolean(aRow),
      `delete returned HTTP ${stolenDelete.status}`,
    );
    check("A's stage is untouched", aRow?.stage === "interested");
    check("A's note is untouched", aRow?.note === "");

    // B's own profile must not have picked up A's answers.
    const profileB = await b.get("/api/me");
    check(
      "B's profile is their own",
      (profileB.body as unknown as { profile: { gradYear: number | null } })
        .profile.gradYear === null,
    );

    /* -------------------------------------------------------------- 10 -- */
    step("10. Personalised eligibility");

    const eligibilityA = await a.get(`/api/jobs/${jobId}/eligibility`);
    check(
      "eligibility resolves for a signed-in user",
      eligibilityA.status === 200,
      `HTTP ${eligibilityA.status}`,
    );

    const verdict = eligibilityA.body as unknown as {
      verdict: string;
      blockers: unknown[];
      unknowns: unknown[];
      missingProfileFields: string[];
      skillOverlap: { matched: string[] };
    };

    check(
      "the verdict is one of the four defined states",
      ["ELIGIBLE", "PROBABLY_ELIGIBLE", "INELIGIBLE", "INSUFFICIENT_INFO"].includes(
        verdict.verdict,
      ),
      verdict.verdict,
    );
    check(
      "blockers and unknowns are separate lists",
      Array.isArray(verdict.blockers) && Array.isArray(verdict.unknowns),
      "a thing we cannot check is not a thing you failed",
    );
    check(
      "no match percentage is returned",
      !JSON.stringify(verdict).match(/"(match|score|percent)[A-Za-z]*":\s*\d/),
    );

    const eligibilityAnon = await anon.get(`/api/jobs/${jobId}/eligibility`);
    check(
      "eligibility needs an account",
      eligibilityAnon.status === 401,
      `HTTP ${eligibilityAnon.status}`,
    );

    /* -------------------------------------------------------------- 11 -- */
    step("11. Tracker persistence");

    await a.patch(`/api/applications/${applicationId}`, { stage: "applied" });
    const afterStage = (
      (await a.get("/api/applications")).body as unknown as {
        items: { stage: string; appliedAt: string | null }[];
      }
    ).items[0];

    check("the stage change persisted", afterStage.stage === "applied");
    check(
      "reaching Applied stamped a date",
      afterStage.appliedAt !== null,
      afterStage.appliedAt?.slice(0, 10),
    );

    // Sign out and back in: the board must still be there.
    await a.post("/api/auth/sign-out", {});
    const afterSignOut = await a.get("/api/saved");
    check(
      "signing out drops access immediately",
      afterSignOut.status === 401,
      `HTTP ${afterSignOut.status}`,
    );

    const backIn = new Client("A2");
    const backInReply = await backIn.post("/api/auth/sign-in/email", {
      email: userA.email,
      password: userA.password,
    });
    check(
      "the same credentials sign in again",
      backInReply.status === 200,
      `HTTP ${backInReply.status}`,
    );

    const restoredSaved = await backIn.get("/api/saved");
    const restoredBoard = await backIn.get("/api/applications");
    const restoredProfile = await backIn.get("/api/me");

    check(
      "the shortlist survives a sign-out and back in",
      (restoredSaved.body as unknown as { ids?: string[] }).ids?.includes(jobId) ===
        true,
    );
    check(
      "the board survives a sign-out and back in",
      (restoredBoard.body as unknown as { items?: { stage: string }[] })
        .items?.[0]?.stage === "applied",
    );
    check(
      "the profile survives a sign-out and back in",
      (restoredProfile.body as unknown as {
        profile?: { gradYear: number | null };
      }).profile?.gradYear === 2027,
    );

    // Leave nothing behind.
    await backIn.del("/api/applications?all=true");
    await backIn.del("/api/saved?all=true");
  }

  /* --------------------------------------------------------------- 12 --- */
  step("12. Password reset");

  const resetRequest = await new Client("reset").post(
    "/api/auth/request-password-reset",
    { email: userA.email, redirectTo: "/reset-password" },
  );
  check(
    "a reset request is accepted",
    resetRequest.status === 200,
    `HTTP ${resetRequest.status}`,
  );

  const unknownReset = await new Client("reset2").post(
    "/api/auth/request-password-reset",
    { email: `ghost-${stamp}@example.test`, redirectTo: "/reset-password" },
  );
  check(
    "an unknown address gets the same answer",
    unknownReset.status === resetRequest.status,
    "no account enumeration",
  );

  const badToken = await new Client("reset3").post("/api/auth/reset-password", {
    newPassword: "a brand new password",
    token: "not-a-real-token",
  });
  check(
    "an invalid reset token is refused",
    badToken.status >= 400,
    `HTTP ${badToken.status}`,
  );

  const resetLink = linkFromLog(userA.email, "/reset-password/");

  if (!resetLink) {
    skip(
      "completing a reset from the emailed link",
      LOG_FILE
        ? "no reset link found in the log"
        : "set AUTH_LOG_FILE to the server log to drive this end to end",
    );
    skip("signing in with the new password", "depends on the step above");
  } else {
    // Follow the link exactly as a browser would, then use the token.
    const landing = await fetch(resetLink, { redirect: "manual" });
    check(
      "the emailed link redirects to the reset page",
      landing.status >= 300 && landing.status < 400,
      `HTTP ${landing.status}`,
    );

    const token = new URL(resetLink).pathname.split("/").pop() ?? "";
    const newPassword = "a replacement password 2026";

    const completed = await new Client("reset4").post(
      "/api/auth/reset-password",
      { newPassword, token },
    );
    check(
      "the reset completes with the emailed token",
      completed.status === 200,
      `HTTP ${completed.status}`,
    );

    const withNew = new Client("A3");
    const newSignIn = await withNew.post("/api/auth/sign-in/email", {
      email: userA.email,
      password: newPassword,
    });
    check(
      "the new password works",
      newSignIn.status === 200,
      `HTTP ${newSignIn.status}`,
    );

    const withOld = await new Client("A4").post("/api/auth/sign-in/email", {
      email: userA.email,
      password: userA.password,
    });
    check(
      "the old password stops working",
      withOld.status === 401,
      `HTTP ${withOld.status}`,
    );

    const reused = await new Client("reset5").post("/api/auth/reset-password", {
      newPassword: "yet another password",
      token,
    });
    check(
      "the reset token cannot be reused",
      reused.status >= 400,
      `HTTP ${reused.status}`,
    );

    userA.password = newPassword;
  }

  /* --------------------------------------------------------------- 12b -- */
  step("12b. Email verification");

  const verifyLink = linkFromLog(userB.email, "/verify-email");

  if (!verifyLink) {
    skip(
      "confirming an email from the emailed link",
      LOG_FILE
        ? "no verification link found in the log"
        : "set AUTH_LOG_FILE to drive this end to end",
    );
  } else {
    const beforeVerify = await b.get("/api/auth/get-session");
    check(
      "the account starts unverified",
      (beforeVerify.body as unknown as { user?: { emailVerified: boolean } })
        .user?.emailVerified === false,
    );

    // Opened through B's own client, because a real user clicks the link in
    // the browser they are signed in to — and that is what lets the server
    // refresh their cached session cookie.
    const visited = await b.get(verifyLink.slice(APP_URL.length));
    check(
      "the verification link is accepted",
      visited.status >= 200 && visited.status < 400,
      `HTTP ${visited.status}`,
    );

    // Bypasses the five-minute session cookie cache, so this asserts what is
    // actually in the database rather than what the cookie last said.
    const afterVerify = await b.get(
      "/api/auth/get-session?disableCookieCache=true",
    );
    check(
      "the account is now verified",
      (afterVerify.body as unknown as { user?: { emailVerified: boolean } })
        .user?.emailVerified === true,
    );
  }

  /* --------------------------------------------------------------- 13 --- */
  step("13. Rate limiting");

  // Reads the same ceiling the server was started with, so the burst is
  // sized to the deployment rather than to a hard-coded guess.
  const ceiling = Number(process.env.AUTH_SIGNIN_MAX ?? 5);
  const attempts = ceiling + 4;

  const burst = new Client("burst");
  const statuses: number[] = [];
  for (let i = 0; i < attempts; i++) {
    const reply = await burst.post("/api/auth/sign-in/email", {
      email: userB.email,
      password: `guess-${i}`,
    });
    statuses.push(reply.status);
  }

  const firstThrottled = statuses.indexOf(429);

  check(
    "repeated failed sign-ins get throttled",
    firstThrottled >= 0,
    `${attempts} attempts against a ceiling of ${ceiling}`,
  );
  check(
    "throttling starts at the configured ceiling",
    firstThrottled >= 0 && firstThrottled <= ceiling,
    `first 429 at attempt ${firstThrottled + 1}`,
  );

  /* -------------------------------------------------------------------- */

  console.log("");
  if (skipped.length > 0) {
    console.log(
      `${YELLOW}${skipped.length} checks skipped${RESET} ${DIM}(listed above)${RESET}`,
    );
  }
  console.log(
    failures === 0
      ? `${GREEN}Authentication verified.${RESET} All ${checks} checks passed against the running app.`
      : `${RED}${failures} of ${checks} checks failed.${RESET}`,
  );

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n${RED}The auth suite could not complete.${RESET}`);
  console.error(error);
  process.exit(1);
});

// This file has no imports, so the marker keeps it a module rather than a
// global script — without it every top-level name would collide with the
// other HTTP suites.
export {};
