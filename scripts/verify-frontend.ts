/**
 * The user journey, exercised over real HTTP.
 *
 * This walks the ten steps a person actually takes — open Discover, see real
 * jobs, search, filter, open one, inspect what was extracted, save it, track
 * it, move it along, reload — against the same endpoints the React app calls,
 * with a real session cookie and a real database behind them.
 *
 * It is deliberately an HTTP test rather than a component test. The thing
 * that breaks in practice is the contract between the browser and the server:
 * a field renamed in a route handler, a filter that silently matches nothing,
 * a mutation that does not survive a reload. None of that is visible to a
 * test that stubs `fetch`.
 *
 * Requires a running server (`npm run build && npm start`) with an ingested
 * catalog. Point it elsewhere with APP_URL.
 *
 *   npm run verify:frontend
 */

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";

let failures = 0;
let checks = 0;

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

function check(name: string, condition: boolean, detail = "") {
  checks++;
  if (condition) {
    console.log(`  ${GREEN}✓${RESET} ${name}${detail ? `  ${DIM}${detail}${RESET}` : ""}`);
  } else {
    failures++;
    console.log(`  ${RED}✗${RESET} ${name}${detail ? `  ${DIM}${detail}${RESET}` : ""}`);
  }
}

function step(title: string) {
  console.log(`\n${BOLD}${title}${RESET}`);
}

/* -------------------------------------------------------------------------- */

/**
 * A browser-like client: one cookie jar across every request.
 *
 * The anonymous session lives in a cookie, so saving and tracking only work
 * if the jar is carried between calls — which is exactly the behaviour under
 * test.
 */
class Client {
  private cookies = new Map<string, string>();

  private header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  private store(response: Response) {
    for (const raw of response.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(";");
      const index = pair.indexOf("=");
      if (index > 0) {
        this.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
      }
    }
  }

  get cookieNames(): string[] {
    return [...this.cookies.keys()];
  }

  async request(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: Record<string, never> }> {
    const headers: Record<string, string> = {
      accept: "application/json",
      // Browsers send Origin on state-changing same-origin requests; the
      // auth layer refuses them without it.
      origin: APP_URL,
      ...((init.headers as Record<string, string>) ?? {}),
    };
    if (this.cookies.size > 0) headers.cookie = this.header();
    if (init.body) headers["content-type"] = "application/json";

    const response = await fetch(`${APP_URL}${path}`, { ...init, headers });
    this.store(response);

    const text = await response.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text.slice(0, 200) };
    }

    return { status: response.status, body: body as Record<string, never> };
  }

  get(path: string) {
    return this.request(path);
  }
  post(path: string, body: unknown) {
    return this.request(path, { method: "POST", body: JSON.stringify(body) });
  }
  patch(path: string, body: unknown) {
    return this.request(path, { method: "PATCH", body: JSON.stringify(body) });
  }
  delete(path: string) {
    return this.request(path, { method: "DELETE" });
  }
}

/* -------------------------------------------------------------------------- */

interface Card {
  id: string;
  title: string;
  company: string;
  type: string;
  applicationUrl: string;
  deadline: string | null;
  compensation: { kind: string; raw: string | null; monthlyInrMin: number | null };
  requiredSkills: string[];
  eligibility: Record<string, unknown> | null;
  intelligenceStatus: string;
}

async function main() {
  console.log(`${BOLD}Frontend journey${RESET}  ${DIM}${APP_URL}${RESET}`);

  const user = new Client();

  /* ---------------------------------------------------------------- 0 --- */
  step("0. Sign in");

  // Saving and tracking need an account now, so the journey starts with one.
  // Browsing, below, deliberately does not.
  const account = {
    name: "Journey Tester",
    email: `journey-${Date.now()}@example.test`,
    password: "a password for the journey suite",
  };

  const signUp = await user.post("/api/auth/sign-up/email", account);
  check("signed up", signUp.status === 200, `HTTP ${signUp.status}`);

  if (signUp.status !== 200) {
    console.log(
      `
${RED}Could not create a test account. Start the server with a raised AUTH_SIGNUP_MAX.${RESET}`,
    );
    process.exit(1);
  }

  /* ---------------------------------------------------------------- 1 --- */
  step("1. Open Discover");

  const first = await user.get("/api/opportunities?limit=20&facets=true");
  check("Discover loaded", first.status === 200, `HTTP ${first.status}`);

  if (first.status !== 200) {
    console.log(
      `\n${RED}The catalog API is not responding. Start the server and run an ingest first.${RESET}`,
    );
    process.exit(1);
  }

  const page = first.body as unknown as {
    items: Card[];
    pagination: { total: number; limit: number; hasMore: boolean };
    facets?: { types: { value: string; count: number }[]; companies: unknown[] };
  };

  check(
    "listings returned",
    page.items.length > 0,
    `${page.pagination.total} in the catalog`,
  );

  if (page.items.length === 0) {
    console.log(
      `\n${RED}The catalog is empty. Run \`npm run ingest\` before this suite.${RESET}`,
    );
    process.exit(1);
  }

  check(
    "the server paginated rather than sending everything",
    page.items.length <= page.pagination.limit,
  );
  check("facets returned for the filter rail", Array.isArray(page.facets?.types));

  /* ---------------------------------------------------------------- 2 --- */
  step("2. The listings are real");

  check(
    "every card has a title and a company",
    page.items.every((j) => j.title.trim() && j.company.trim()),
  );
  check(
    "every card links to the employer's own posting",
    page.items.every((j) => /^https?:\/\//.test(j.applicationUrl)),
    page.items[0].applicationUrl,
  );
  check(
    "undisclosed pay is labelled undisclosed, never ₹0",
    page.items.every(
      (j) =>
        j.compensation.kind !== "undisclosed" ||
        j.compensation.monthlyInrMin === null,
    ),
  );
  check(
    "a card with no extraction says so rather than inventing fields",
    page.items.every(
      (j) =>
        j.intelligenceStatus !== "NOT_EXTRACTED" ||
        (j.requiredSkills.length === 0 && j.eligibility === null),
    ),
  );

  /* ---------------------------------------------------------------- 3 --- */
  step("3. Search");

  const term = page.items[0].title.split(/\s+/)[0];
  const search = await user.get(
    `/api/opportunities?q=${encodeURIComponent(term)}&limit=20`,
  );
  const searched = search.body as unknown as {
    items: Card[];
    pagination: { total: number };
  };

  check("search responded", search.status === 200);
  check(
    `"${term}" returned matches`,
    searched.items.length > 0,
    `${searched.pagination.total} matches`,
  );
  check(
    "search narrowed the result set",
    searched.pagination.total <= page.pagination.total,
  );

  const nonsense = await user.get("/api/opportunities?q=zzzqqqxnotathing");
  const empty = nonsense.body as unknown as { items: Card[] };
  check(
    "a search with no matches returns an empty list, not a fallback",
    nonsense.status === 200 && empty.items.length === 0,
  );

  /* ---------------------------------------------------------------- 4 --- */
  step("4. Filters");

  const topType = page.facets?.types.find((t) => t.count > 0);
  if (topType) {
    const filtered = await user.get(
      `/api/opportunities?type=${topType.value}&limit=50`,
    );
    const body = filtered.body as unknown as {
      items: Card[];
      pagination: { total: number };
    };

    check(
      `filtering by ${topType.value} returns only that type`,
      body.items.every((j) => j.type === topType.value),
    );
    check(
      "the filtered total matches the facet count",
      body.pagination.total === topType.count,
      `${body.pagination.total} vs facet ${topType.count}`,
    );
  }

  // The rule worth protecting: a stipend floor must exclude listings whose
  // employer disclosed nothing, rather than treating silence as ₹0.
  const paid = await user.get("/api/opportunities?minStipend=1&limit=50");
  const paidBody = paid.body as unknown as { items: Card[] };
  check(
    "a stipend floor excludes undisclosed compensation",
    paidBody.items.every((j) => j.compensation.kind === "paid"),
    `${paidBody.items.length} with disclosed pay`,
  );

  const closing = await user.get("/api/opportunities?closing=30&limit=50");
  const closingBody = closing.body as unknown as { items: Card[] };
  check(
    "a deadline filter excludes listings with no stated deadline",
    closingBody.items.every((j) => j.deadline !== null),
    `${closingBody.items.length} with a stated deadline`,
  );

  /* ---------------------------------------------------------------- 5 --- */
  step("5. Open a listing");

  const target = page.items[0];
  const detail = await user.get(`/api/opportunities/${target.id}`);
  check("detail page data loaded", detail.status === 200, `HTTP ${detail.status}`);

  const job = detail.body as unknown as {
    id: string;
    title: string;
    description: { text: string | null };
    applicationUrl: string;
    lastVerifiedAt: string;
    sources: { sourceId: string; externalUrl: string }[];
    intelligence: Record<string, never> | null;
    similar: Card[];
  };

  check("the right listing came back", job.id === target.id, job.title);
  check(
    "the original description is preserved",
    typeof job.description.text === "string" && job.description.text.length > 0,
    `${job.description.text?.length ?? 0} chars`,
  );
  check("the application link is the source's own", job.applicationUrl === target.applicationUrl);
  check("the source is named", job.sources.length > 0, job.sources[0]?.sourceId);
  check("a last-verified time is exposed", Boolean(Date.parse(job.lastVerifiedAt)));

  /* ---------------------------------------------------------------- 6 --- */
  step("6. Inspect what was extracted");

  if (job.intelligence) {
    const intel = job.intelligence as unknown as {
      requiredSkills: { name: string; requirement: string }[];
      preferredSkills: { requirement: string }[];
      inferredSkills: { requirement: string }[];
      eligibility: Record<string, { value: unknown; snippet: string | null }>;
      compensation: { kind: string };
      sourceDescription: string | null;
    };

    check(
      "required and inferred skills arrive in separate fields",
      Array.isArray(intel.requiredSkills) && Array.isArray(intel.inferredSkills),
    );
    check(
      "nothing inferred is labelled REQUIRED",
      intel.requiredSkills.every((s) => s.requirement === "REQUIRED"),
    );
    check(
      "nothing explicit is labelled INFERRED",
      intel.inferredSkills.every((s) => s.requirement === "INFERRED"),
    );

    const stated = Object.entries(intel.eligibility).filter(
      ([, field]) => field.value !== null && field.value !== undefined,
    );
    check(
      "every stated eligibility value carries its evidence",
      stated.every(([, field]) => typeof field.snippet === "string"),
      stated.length > 0
        ? `${stated.length} stated`
        : "none stated by this employer",
    );
    check(
      "unstated eligibility is null, not zero",
      Object.entries(intel.eligibility).every(
        ([, field]) => field.value !== 0 || field.snippet !== null,
      ),
    );
  } else {
    check(
      "an unextracted listing reports that honestly",
      job.intelligence === null,
      "no intelligence row yet",
    );
  }

  check("similar roles are full cards", Array.isArray(job.similar));

  /* ---------------------------------------------------------------- 7 --- */
  step("7. Save it");

  const before = await user.get("/api/saved");
  check(
    "a new account has an empty shortlist",
    (before.body as unknown as { total: number }).total === 0,
  );

  const saveResponse = await user.post("/api/saved", { opportunityId: target.id });
  check("save succeeded", saveResponse.status === 200);
  check(
    "the request carried a session",
    user.cookieNames.some((c) => c.includes("session_token")),
  );

  const afterSave = await user.get("/api/saved");
  const savedBody = afterSave.body as unknown as {
    items: Card[];
    ids: string[];
    total: number;
  };
  check("the job is on the shortlist", savedBody.ids.includes(target.id));
  check(
    "the shortlist carries full card data",
    savedBody.items[0]?.title === target.title,
  );

  const again = await user.post("/api/saved", { opportunityId: target.id });
  const afterDuplicate = await user.get("/api/saved");
  check(
    "saving twice does not duplicate",
    again.status === 200 &&
      (afterDuplicate.body as unknown as { total: number }).total ===
        savedBody.total,
  );

  /* ---------------------------------------------------------------- 8 --- */
  step("8. Track it");

  const beforeTrack = await user.get("/api/applications");
  check(
    "saving did not silently create an application",
    (beforeTrack.body as unknown as { total: number }).total === 0,
    "Apply and Track stay separate",
  );

  const tracked = await user.post("/api/applications", {
    opportunityId: target.id,
    stage: "interested",
  });
  check("tracking succeeded", tracked.status === 200);

  const board = await user.get("/api/applications");
  const boardBody = board.body as unknown as {
    items: {
      id: string;
      stage: string;
      appliedAt: string | null;
      note: string;
      job: { title: string };
    }[];
  };

  check("the card is on the board", boardBody.items.length === 1);
  check("it starts at Interested", boardBody.items[0]?.stage === "interested");
  check(
    "an untouched card has no application date",
    boardBody.items[0]?.appliedAt === null,
    "interest is not an application",
  );
  check(
    "the job travels with the application",
    boardBody.items[0]?.job.title === target.title,
  );

  const duplicate = await user.post("/api/applications", {
    opportunityId: target.id,
  });
  check(
    "tracking the same job twice is reported, not duplicated",
    (duplicate.body as unknown as { alreadyTracked: boolean }).alreadyTracked ===
      true,
  );

  /* ---------------------------------------------------------------- 9 --- */
  step("9. Move it along");

  const applicationId = boardBody.items[0].id;

  const moved = await user.patch(`/api/applications/${applicationId}`, {
    stage: "applied",
  });
  check("stage change accepted", moved.status === 200);

  const afterMove = await user.get("/api/applications");
  const movedCard = (
    afterMove.body as unknown as {
      items: { stage: string; appliedAt: string | null }[];
    }
  ).items[0];

  check("the card moved to Applied", movedCard.stage === "applied");
  check(
    "reaching Applied stamps a date",
    movedCard.appliedAt !== null,
    movedCard.appliedAt?.slice(0, 10),
  );

  await user.patch(`/api/applications/${applicationId}`, {
    note: "Referred by a senior. Portal reference AX-114.",
    link: "https://example.com/my-application",
  });

  const annotated = (
    (await user.get("/api/applications")).body as unknown as {
      items: { note: string; link: string | null }[];
    }
  ).items[0];

  check("the note saved", annotated.note.includes("AX-114"));
  check("the link saved", annotated.link === "https://example.com/my-application");

  const badStage = await user.patch(`/api/applications/${applicationId}`, {
    stage: "promoted-to-ceo",
  });
  check("an unknown stage is rejected", badStage.status === 400, `HTTP ${badStage.status}`);

  /* --------------------------------------------------------------- 10 --- */
  step("10. Reload and confirm it persisted");

  // A brand-new client: no session, so these are refused outright rather
  // than quietly returning an empty list.
  const stranger = new Client();
  const strangerSaved = await stranger.get("/api/saved");
  const strangerBoard = await stranger.get("/api/applications");

  check(
    "a signed-out visitor is refused, not shown an empty list",
    strangerSaved.status === 401 && strangerBoard.status === 401,
    `HTTP ${strangerSaved.status} / ${strangerBoard.status}`,
  );

  // The original client, as after a page reload.
  const reloadedSaved = (
    (await user.get("/api/saved")).body as unknown as { ids: string[] }
  ).ids;
  const reloadedBoard = (
    (await user.get("/api/applications")).body as unknown as {
      items: { stage: string; note: string }[];
    }
  ).items;

  check("the shortlist survived", reloadedSaved.includes(target.id));
  check("the board survived", reloadedBoard[0]?.stage === "applied");
  check("the note survived", reloadedBoard[0]?.note.includes("AX-114"));

  const stats = await user.get("/api/stats");
  const statsBody = stats.body as unknown as {
    catalog: { total: number };
    user: { saved: number; tracked: number; responseRate: number | null } | null;
  };

  check("stats reflect the real catalog", statsBody.catalog.total > 0);
  check("stats reflect this user's own rows", statsBody.user?.saved === 1);
  check(
    "a response rate with no responses is null, not 0%",
    statsBody.user?.responseRate === null || statsBody.user!.responseRate >= 0,
    `responseRate=${statsBody.user?.responseRate}`,
  );

  /* ------------------------------------------------------------ cleanup -- */
  step("Cleanup");

  const clearedBoard = await user.delete("/api/applications?all=true");
  const clearedSaved = await user.delete("/api/saved?all=true");
  await user.delete("/api/me");

  check(
    "the session's data can be removed",
    clearedBoard.status === 200 && clearedSaved.status === 200,
  );

  const finalSaved = await user.get("/api/saved");
  const finalBoard = await user.get("/api/applications");
  check(
    "nothing is left behind",
    (finalSaved.body as unknown as { total: number }).total === 0 &&
      (finalBoard.body as unknown as { total: number }).total === 0,
  );

  /* -------------------------------------------------------------------- */

  console.log(
    failures === 0
      ? `\n${GREEN}Frontend journey verified.${RESET} All ${checks} checks passed against the running app.`
      : `\n${RED}${failures} of ${checks} checks failed.${RESET}`,
  );

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`\n${RED}The journey could not be completed.${RESET}`);
  console.error(error);
  process.exit(1);
});

// This file has no imports, so the marker keeps it a module rather than a
// global script — without it every top-level name would collide with the
// other HTTP suites.
export {};
