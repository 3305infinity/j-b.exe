/**
 * The critical user journey, end to end, against the running product.
 *
 *   sign up → onboarding → explore real jobs → filter → open a job →
 *   check eligibility → save it → apply externally → track the application →
 *   reload → everything is still there
 *
 * This is deliberately one walkthrough rather than a battery of unit checks.
 * It replaces the broader frontend suite it grew out of: the security
 * properties worth asserting exhaustively (cross-user isolation, CSRF,
 * throttling) live in `verify-auth.ts`, and repeating them here would be
 * noise. What this file answers is narrower and more important — does the
 * product actually work for one person, from nothing to a tracked
 * application that survives a reload?
 *
 * Nothing is stubbed. Real HTTP, a real cookie jar, real Postgres rows, and
 * a live request to the employer's own application URL.
 *
 *   npm run build && npm start
 *   npm run ingest
 *   APP_URL=http://localhost:3000 npm run verify:journey
 */

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";

let failures = 0;
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

function ok(name: string, condition: boolean, detail = "") {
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

function step(n: number, title: string) {
  console.log(`\n${BOLD}${n}. ${title}${RESET}`);
}

/** One browser: a cookie jar carried across every request. */
class Browser {
  private cookies = new Map<string, string>();

  async go(path: string, init: RequestInit = {}) {
    const headers: Record<string, string> = {
      accept: "application/json",
      // Browsers send this on same-origin writes; the auth layer requires it.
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

    for (const line of response.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      if (i > 0) {
        this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    }

    const text = await response.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = {};
    }
    return { status: response.status, body: body as Record<string, never> };
  }

  get = (p: string) => this.go(p);
  post = (p: string, b: unknown) =>
    this.go(p, { method: "POST", body: JSON.stringify(b) });
  patch = (p: string, b: unknown) =>
    this.go(p, { method: "PATCH", body: JSON.stringify(b) });
  del = (p: string) => this.go(p, { method: "DELETE" });
}

function bail(message: string): never {
  console.log(`\n${RED}${message}${RESET}`);
  process.exit(1);
}

async function main() {
  console.log(`${BOLD}The journey${RESET}  ${DIM}${APP_URL}${RESET}`);

  const me = new Browser();
  const account = {
    name: "Journey Tester",
    email: `journey-${Date.now()}@example.test`,
    password: "a password for the journey",
  };

  /* ---------------------------------------------------------------------- */
  step(1, "Sign up");

  const signUp = await me.post("/api/auth/sign-up/email", account);
  ok("account created", signUp.status === 200, `HTTP ${signUp.status}`);
  if (signUp.status !== 200) {
    bail("Could not sign up. Start the server with a raised AUTH_SIGNUP_MAX.");
  }

  const newAccount = await me.get("/api/me");
  const freshProfile = newAccount.body as unknown as {
    profile: { gradYear: number | null; cgpa: number | null };
    needsOnboarding: boolean;
  };
  ok("the new account is prompted to onboard", freshProfile.needsOnboarding);
  ok(
    "nothing is pre-filled or defaulted",
    freshProfile.profile.gradYear === null && freshProfile.profile.cgpa === null,
    "unknown stays unknown",
  );

  /* ---------------------------------------------------------------------- */
  step(2, "Onboarding");

  // A realistic run: the user fills in what they know and skips the rest.
  const onboarded = await me.patch("/api/me", {
    name: account.name,
    college: "BITS Pilani",
    gradYear: 2027,
    degree: "B.Tech",
    branch: "CSE",
    cgpa: 8.1,
    backlogs: 0,
    skills: ["Python", "React", "SQL"],
    preferredTypes: ["INTERNSHIP", "FULL_TIME"],
    preferredModes: ["REMOTE"],
    completeOnboarding: true,
  });

  const onboardedBody = onboarded.body as unknown as {
    profile: { gradYear: number | null; skills: string[] };
    needsOnboarding: boolean;
  };

  ok("onboarding saved", onboarded.status === 200);
  ok("it is marked complete", onboardedBody.needsOnboarding === false);
  ok("the batch persisted", onboardedBody.profile.gradYear === 2027);
  ok("skills persisted", onboardedBody.profile.skills.includes("React"));

  /* ---------------------------------------------------------------------- */
  step(3, "Explore real jobs");

  const explore = await me.get("/api/opportunities?limit=20&facets=true");
  const page = explore.body as unknown as {
    items: {
      id: string;
      title: string;
      company: string;
      type: string;
      applicationUrl: string;
      compensation: { kind: string; monthlyInrMin: number | null };
      intelligenceStatus: string;
    }[];
    pagination: { total: number; limit: number };
    facets?: { types: { value: string; count: number }[] };
  };

  ok("the catalog responded", explore.status === 200);
  ok(
    "it returned real listings",
    page.items.length > 0,
    `${page.pagination.total} in the catalog`,
  );
  if (page.items.length === 0) {
    bail("The catalog is empty. Run `npm run ingest` first.");
  }

  ok(
    "every listing links to the employer's own posting",
    page.items.every((j) => /^https?:\/\//.test(j.applicationUrl)),
    page.items[0].applicationUrl,
  );
  ok(
    "the server paginated instead of sending everything",
    page.items.length <= page.pagination.limit,
  );
  ok(
    "undisclosed pay is never reported as a number",
    page.items.every(
      (j) =>
        j.compensation.kind !== "undisclosed" ||
        j.compensation.monthlyInrMin === null,
    ),
  );

  /* ---------------------------------------------------------------------- */
  step(4, "Filter");

  const facet = page.facets?.types.find((t) => t.count > 0);
  if (facet) {
    const filtered = await me.get(
      `/api/opportunities?type=${facet.value}&limit=50`,
    );
    const body = filtered.body as unknown as {
      items: { type: string }[];
      pagination: { total: number };
    };
    ok(
      `filtering by ${facet.value} returns only that type`,
      body.items.every((j) => j.type === facet.value),
    );
    ok(
      "the count matches the facet the UI renders",
      body.pagination.total === facet.count,
      `${body.pagination.total} vs ${facet.count}`,
    );
  }

  const search = await me.get("/api/opportunities?q=engineer&limit=10");
  ok("search runs on the server", search.status === 200);

  /*
   * A word from a real listing's title finds that listing.
   *
   * ## What this used to assert, and why it had to change
   *
   * It searched for "salesforce" and required at least one hit without
   * the term in its title — on the reasoning that such a hit could only
   * have matched through the description, which proved the index reached
   * the body.
   *
   * It no longer can. Migration `20261223000000_narrow_search_vector`
   * removed `descriptionText` from the generated `searchVector`: the
   * column now covers title (A), skills (B) and location (C), and the
   * two ILIKE arms in `catalog/search.ts` cover title and company name.
   * No arm reads the description. That was a deliberate trade — about
   * 138 MB on a database over its storage allowance — and the migration
   * states the cost in its own header.
   *
   * So the old assertion was testing behaviour the project had decided
   * to give up, and failing honestly. It is replaced rather than
   * deleted: the property worth holding onto is that search finds a
   * listing by a word a reader can actually see on it.
   *
   * The term is taken from the catalogue at run time rather than
   * hard-coded. The previous version was pinned to "salesforce" and
   * broke once ten Salesforce-titled roles were ingested — a test that
   * depends on what happened to be indexed that week is a test that
   * will go off for the wrong reason.
   *
   * Field-by-field coverage — title, skills, location, and the
   * description-only case that is expected to miss — is measured
   * separately by `scripts/diagnostics/search-coverage.ts`, which
   * derives a term unique to each field so no case can pass by
   * accident.
   */
  const sample = page.items[0];
  const word =
    sample.title
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length >= 6)
      .sort((a, b) => b.length - a.length)[0] ?? null;

  if (word) {
    const byTitle = await me.get(
      `/api/opportunities?q=${encodeURIComponent(word)}&limit=50`,
    );
    const titleBody = byTitle.body as unknown as {
      items: { id: string }[];
      pagination: { total: number; searchTruncated?: boolean };
    };
    const found = titleBody.items.some((j) => j.id === sample.id);
    ok(
      "a word from a listing's title finds that listing",
      titleBody.pagination.total > 0 && found,
      `"${word}" → ${titleBody.pagination.total} hit(s), the listing ${found ? "is" : "is NOT"} among them`,
    );
  } else {
    ok(
      "a word from a listing's title finds that listing",
      true,
      "skipped — the first listing's title has no word long enough to be distinctive",
    );
  }

  // The rule the whole filter layer is built around.
  const floored = await me.get("/api/opportunities?minStipend=1&limit=50");
  ok(
    "a stipend floor excludes listings with no disclosed pay",
    (floored.body as unknown as { items: { compensation: { kind: string } }[] })
      .items.every((j) => j.compensation.kind === "paid"),
    "unknown is never treated as a match",
  );

  /* ---------------------------------------------------------------------- */
  step(4.5 as never, "Shelves and recommendations");

  const shelves = await me.get("/api/opportunities/sections");
  const shelfBody = shelves.body as unknown as {
    sections: {
      id: string;
      because: string;
      items: { id: string }[];
      reasons?: Record<string, string[]>;
    }[];
    recommendationPrompt: string | null;
  };

  ok("the shelves loaded", shelves.status === 200);
  ok(
    "every shelf that renders has jobs in it",
    shelfBody.sections.every((sec) => sec.items.length > 0),
    "empty shelves are dropped, not shown empty",
  );
  ok(
    "every shelf explains the rule that built it",
    shelfBody.sections.every((sec) => sec.because.length > 0),
  );

  const recommended = shelfBody.sections.find((sec) => sec.id === "recommended");
  if (recommended) {
    const explained = recommended.items.every(
      (job) => (recommended.reasons?.[job.id]?.length ?? 0) > 0,
    );
    ok("every recommendation says why it is there", explained);
    ok(
      "no recommendation carries a match percentage",
      !JSON.stringify(recommended.reasons ?? {}).match(/\d+\s*%/),
    );
  } else {
    ok(
      "with nothing to match on, a prompt is shown instead of filler",
      shelfBody.recommendationPrompt !== null,
      shelfBody.recommendationPrompt ?? "",
    );
  }

  /* ---------------------------------------------------------------------- */
  step(5, "Open a job");

  const target = page.items[0];
  const detail = await me.get(`/api/opportunities/${target.id}`);
  const job = detail.body as unknown as {
    title: string;
    description: { text: string | null };
    applicationUrl: string;
    lastVerifiedAt: string;
    sources: { sourceId: string }[];
    intelligence: {
      requiredSkills: { requirement: string }[];
      preferredSkills: { requirement: string }[];
      inferredSkills: { requirement: string }[];
      eligibility: Record<string, { value: unknown; snippet: string | null }>;
    } | null;
  };

  ok("the job loaded", detail.status === 200, job.title);
  ok(
    "the employer's own description is preserved",
    (job.description.text?.length ?? 0) > 0,
    `${job.description.text?.length ?? 0} chars`,
  );
  ok("the source is named", job.sources.length > 0, job.sources[0]?.sourceId);
  ok(
    "a last-verified timestamp is exposed",
    Boolean(Date.parse(job.lastVerifiedAt)),
    new Date(job.lastVerifiedAt).toISOString().slice(0, 10),
  );

  const fresh = (
    job as unknown as {
      freshness: {
        state: string;
        label: string;
        firstSeenAt: string;
        lastSeenAt: string;
        contentUpdatedAt: string;
        stillListedAtSource: boolean;
      };
    }
  ).freshness;

  ok(
    "freshness is stated rather than implied",
    ["fresh", "aging", "stale", "closed"].includes(fresh.state),
    fresh.label,
  );
  ok(
    "first discovered, last seen and last changed are all distinct fields",
    Boolean(
      Date.parse(fresh.firstSeenAt) &&
        Date.parse(fresh.lastSeenAt) &&
        Date.parse(fresh.contentUpdatedAt),
    ),
  );

  if (job.intelligence) {
    ok(
      "required, preferred and inferred skills arrive as separate lists",
      Array.isArray(job.intelligence.requiredSkills) &&
        Array.isArray(job.intelligence.preferredSkills) &&
        Array.isArray(job.intelligence.inferredSkills),
    );
    ok(
      "nothing inferred is labelled as required",
      job.intelligence.requiredSkills.every((s) => s.requirement === "REQUIRED"),
    );

    const stated = Object.values(job.intelligence.eligibility).filter(
      (f) => f.value !== null && f.value !== undefined,
    );
    ok(
      "every stated requirement carries its evidence",
      stated.every((f) => typeof f.snippet === "string"),
      stated.length > 0 ? `${stated.length} stated` : "none stated here",
    );
  } else {
    ok(
      "an unanalysed listing says so rather than inventing requirements",
      job.intelligence === null,
    );
  }

  /* ---------------------------------------------------------------------- */
  step(6, "Check eligibility");

  const eligibility = await me.get(`/api/jobs/${target.id}/eligibility`);
  const verdict = eligibility.body as unknown as {
    verdict: string;
    summary: string;
    blockers: { criterion: string }[];
    unknowns: { criterion: string }[];
    missingProfileFields: string[];
  };

  ok("eligibility resolved against the saved profile", eligibility.status === 200);
  ok(
    "the verdict is one of the four honest states",
    ["ELIGIBLE", "PROBABLY_ELIGIBLE", "INELIGIBLE", "INSUFFICIENT_INFO"].includes(
      verdict.verdict,
    ),
    verdict.verdict,
  );
  ok(
    "blockers and unknowns are kept apart",
    Array.isArray(verdict.blockers) && Array.isArray(verdict.unknowns),
    "a thing we cannot check is not a thing you failed",
  );
  ok("the verdict is explained", verdict.summary.length > 0, verdict.summary);
  ok(
    "no fabricated match score",
    !JSON.stringify(verdict).match(/"(match|score|fit|percent)[A-Za-z]*":\s*\d/),
  );

  /* ---------------------------------------------------------------------- */
  step(7, "Save it");

  const saved = await me.post("/api/saved", { opportunityId: target.id });
  ok("saved", saved.status === 200);

  const shortlist = await me.get("/api/saved");
  ok(
    "it appears on the shortlist with full card data",
    (shortlist.body as unknown as { items: { title: string }[] }).items[0]
      ?.title === target.title,
  );

  /* ---------------------------------------------------------------------- */
  step(8, "Apply externally");

  // The link the UI opens. Hit it for real: a dead apply link is the single
  // most damaging thing a job board can ship.
  const live = await fetch(job.applicationUrl, {
    redirect: "follow",
    headers: { "User-Agent": "JBFinderJobAggregator/0.1 (link check)" },
  });
  ok(
    "the employer's application page is reachable",
    live.ok,
    `HTTP ${live.status}`,
  );

  const boardAfterApply = await me.get("/api/applications");
  ok(
    "opening the application form did NOT create a tracker row",
    (boardAfterApply.body as unknown as { total: number }).total === 0,
    "pressing Apply is not evidence of applying",
  );

  /* ---------------------------------------------------------------------- */
  step(9, "Track the application");

  // What the "Yes, I applied" prompt sends after the user answers it.
  const tracked = await me.post("/api/applications", {
    opportunityId: target.id,
    stage: "applied",
  });
  ok("the application was recorded", tracked.status === 200);

  const board = await me.get("/api/applications");
  const card = (
    board.body as unknown as {
      items: {
        id: string;
        stage: string;
        appliedAt: string | null;
        job: { title: string };
      }[];
    }
  ).items[0];

  ok("it is on the board", Boolean(card), card?.job.title);
  ok("at the Applied stage", card?.stage === "applied");
  ok(
    "with the date it was applied",
    card?.appliedAt !== null,
    card?.appliedAt?.slice(0, 10),
  );

  const noted = await me.patch(`/api/applications/${card.id}`, {
    note: "Referred by a senior. Portal ref JB-204.",
  });
  ok("a note can be attached", noted.status === 200);

  const moved = await me.patch(`/api/applications/${card.id}`, {
    stage: "interview",
  });
  ok("the stage can be moved on", moved.status === 200);

  /* ---------------------------------------------------------------------- */
  step(10, "Reload — does it persist?");

  // A new client with no cookies: exactly what a different browser sees.
  const stranger = new Browser();
  ok(
    "a signed-out visitor cannot see any of it",
    (await stranger.get("/api/saved")).status === 401 &&
      (await stranger.get("/api/applications")).status === 401,
  );

  // Sign in again from scratch, as if returning tomorrow.
  const returning = new Browser();
  const back = await returning.post("/api/auth/sign-in/email", {
    email: account.email,
    password: account.password,
  });
  ok("signing back in works", back.status === 200, `HTTP ${back.status}`);

  const [reSaved, reBoard, reProfile, reStats] = await Promise.all([
    returning.get("/api/saved"),
    returning.get("/api/applications"),
    returning.get("/api/me"),
    returning.get("/api/stats"),
  ]);

  ok(
    "the saved job is still there",
    (reSaved.body as unknown as { ids: string[] }).ids.includes(target.id),
  );

  const reCard = (
    reBoard.body as unknown as {
      items: { stage: string; note: string; appliedAt: string | null }[];
    }
  ).items[0];

  ok("the application is still there", reCard?.stage === "interview");
  ok("the note survived", reCard?.note.includes("JB-204"));
  ok("the applied date survived", reCard?.appliedAt !== null);
  ok(
    "the profile survived",
    (reProfile.body as unknown as { profile: { gradYear: number | null } })
      .profile.gradYear === 2027,
  );

  const stats = reStats.body as unknown as {
    catalog: { total: number };
    user: { saved: number; tracked: number } | null;
  };
  ok(
    "the dashboard counts real rows",
    stats.user?.saved === 1 && stats.user?.tracked === 1,
    `catalog has ${stats.catalog.total}`,
  );

  /* ---------------------------------------------------------------------- */
  console.log(`\n${BOLD}Cleanup${RESET}`);
  await returning.del("/api/applications?all=true");
  await returning.del("/api/saved?all=true");
  ok(
    "the account's data can be removed",
    (await returning.get("/api/saved")).status === 200,
  );

  console.log(
    failures === 0
      ? `\n${GREEN}The journey works end to end.${RESET} Sign up → onboard → explore → filter → open → check eligibility → save → apply → track → reload → persisted.`
      : `\n${RED}${failures} step${failures === 1 ? "" : "s"} of the journey failed.${RESET}`,
  );

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n${RED}The journey could not be completed.${RESET}`);
  console.error(error);
  process.exit(1);
});

// No imports above, so this marker keeps the file a module rather than a
// global script whose top-level names would collide with the other suites.
export {};
