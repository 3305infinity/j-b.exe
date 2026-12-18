/**
 * Source status, credentials and the Kaggle connector.
 *
 *     npm run verify:sources
 *
 * Three things are under test here, and they share a theme: a source
 * should never look more capable than it is.
 *
 *  - The status model. "Awaiting authorization" used to cover a free API
 *    key, a commercial licence and a robots.txt that forbids the only
 *    useful path. A reader could not tell which of those they could fix.
 *  - The credential check, which must answer "is it set" without the value
 *    ever reaching a response, a log or the browser bundle.
 *  - The Kaggle connector, which runs on the operator's own token and must
 *    fail loudly rather than quietly return nothing when that token is
 *    absent — an empty result would read to the lifecycle pass as Kaggle
 *    having closed every competition at once.
 *
 * Nothing here touches the network or the database. The Kaggle tests run
 * against a scripted HTTP client, so they are deterministic and cannot
 * spend anyone's API quota.
 */
import "dotenv/config";

import { SOURCE_BLOCKERS } from "../src/lib/sources/blockers";
import { SOURCE_CATALOG } from "../src/lib/sources/catalog";
import {
  COVERAGE_LABEL,
  COVERAGE_MEANING,
  COVERAGE_ORDER,
  coverageStatus,
} from "../src/lib/sources/coverage";
import { kaggleConnector } from "../src/server/ingestion/connectors/kaggle";
import type {
  ConnectorContext,
  ConnectorLogger,
  HttpClient,
  RawJob,
} from "../src/server/ingestion/types";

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

const silent: ConnectorLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/** An HTTP client that replays scripted pages and records what was asked. */
function scripted(pages: unknown[]): HttpClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async getJson<T>(url: string): Promise<T> {
      calls.push(url);
      const page = Number(new URL(url).searchParams.get("page") ?? "1");
      return (pages[page - 1] ?? []) as T;
    },
    async getText() {
      throw new Error("not used");
    },
  };
}

function ctx(http: HttpClient, limit = 100): ConnectorContext {
  return {
    board: { boardIdentifier: "competitions" },
    http,
    logger: silent,
    limit,
  };
}

const future = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString();
const past = (days: number) =>
  new Date(Date.now() - days * 86_400_000).toISOString();

function competition(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    ref: "titanic-redux",
    title: "Titanic Redux",
    url: "https://www.kaggle.com/competitions/titanic-redux",
    description: "Predict survival.",
    organizationName: "Kaggle",
    category: "Getting Started",
    reward: "Knowledge",
    deadline: future(30),
    ...over,
  };
}

/** A full page, so the connector's "short page ends it" rule does not fire. */
function fullPage(n: number, over: Record<string, unknown> = {}) {
  return Array.from({ length: 20 }, (_, i) =>
    competition({ id: n * 100 + i, ref: `c-${n}-${i}`, ...over }),
  );
}

/* ------------------------------------------------------------------ *
 * The status model
 * ------------------------------------------------------------------ */

function statusModel() {
  section("Every source says why it is not live");

  const needsBlocker = SOURCE_CATALOG.filter(
    (s) => s.kind === "PLACEHOLDER" || s.kind === "AUTHENTICATED_API",
  );
  const missing = needsBlocker.filter((s) => !SOURCE_BLOCKERS[s.id]);
  check(
    "every placeholder and credentialed source has a blocker entry",
    missing.length === 0,
    missing.map((s) => s.id).join(", ") || `${needsBlocker.length} checked`,
  );

  const orphans = Object.keys(SOURCE_BLOCKERS).filter(
    (id) => !SOURCE_CATALOG.some((s) => s.id === id),
  );
  check(
    "no blocker describes a source that does not exist",
    orphans.length === 0,
    orphans.join(", "),
  );

  for (const [id, b] of Object.entries(SOURCE_BLOCKERS)) {
    if (b.status !== "configuration-required") continue;
    check(
      `${id} names the variables it needs`,
      (b.requiredEnv?.length ?? 0) > 0,
      (b.requiredEnv ?? []).join(", "),
    );
  }

  const vague = Object.entries(SOURCE_BLOCKERS).filter(
    ([, b]) => b.nextAction.trim().length < 20,
  );
  check(
    "every blocker states a next action",
    vague.length === 0,
    vague.map(([id]) => id).join(", "),
  );

  const undated = Object.entries(SOURCE_BLOCKERS).filter(
    ([, b]) => !/^\d{4}-\d{2}-\d{2}$/.test(b.checkedOn),
  );
  check(
    "every blocker is dated, so a stale claim can be spotted",
    undated.length === 0,
    undated.map(([id]) => id).join(", "),
  );

  check(
    "every status has a label and a meaning",
    COVERAGE_ORDER.every(
      (s) => Boolean(COVERAGE_LABEL[s]) && Boolean(COVERAGE_MEANING[s]),
    ),
  );
}

function statusResolution() {
  section("Credentials decide configuration-required, not permission");

  const serpapi = SOURCE_CATALOG.find((s) => s.id === "serpapi")!;
  const quiet = {
    boardsRegistered: 0,
    listingsLive: 0,
    lastSuccessfulSyncAt: null,
    lastFailureAt: null,
  };

  check(
    "a configurable source with no key reports configuration-required",
    coverageStatus(serpapi, { ...quiet, credentialsPresent: false }) ===
      "configuration-required",
  );
  check(
    "and is not reported that way once the key is present",
    coverageStatus(serpapi, { ...quiet, credentialsPresent: true }) ===
      "discovery",
  );
  check(
    "an unknown credential state is treated as missing, not as configured",
    coverageStatus(serpapi, quiet) === "configuration-required",
  );

  /*
   * The distinction the old model could not make: a free key the operator
   * can create, versus a licence they cannot.
   */
  const naukri = SOURCE_CATALOG.find((s) => s.id === "naukri")!;
  check(
    "a licence-gated source is partnership-required, not configuration",
    coverageStatus(naukri, quiet) === "partnership-required",
  );

  const hackerrank = SOURCE_CATALOG.find((s) => s.id === "hackerrank")!;
  check(
    "a source whose robots.txt forbids the useful paths is blocked",
    coverageStatus(hackerrank, quiet) === "blocked",
  );

  /*
   * Freshersworld reads as the counter-example to the whole status model:
   * `Allow:/` in robots.txt, a public sitemap of per-job URLs, and a
   * Terms of Use that forbids automated agents and names Jobs as content
   * that may not be reproduced. Pinned here because the cheap mistake is
   * to re-derive "it is crawlable" from robots.txt and downgrade it.
   */
  const freshersworld = SOURCE_CATALOG.find((s) => s.id === "freshersworld")!;
  check(
    "a contractual prohibition outranks a permissive robots.txt",
    coverageStatus(freshersworld, quiet) === "partnership-required",
  );
  check(
    "and the clause itself is on record, not just the conclusion",
    SOURCE_BLOCKERS.freshersworld!.reason.includes("automated agents") &&
      SOURCE_BLOCKERS.freshersworld!.reason.includes("including Jobs"),
  );
  check(
    "a blocked source still names a legitimate way to get the coverage",
    (SOURCE_BLOCKERS.freshersworld!.alternativeRoute ?? "").includes(
      "careers pages",
    ),
  );

  /*
   * The three Indian-platform candidates, each pinned to the reason it
   * failed rather than to the verdict alone. All three look integrable
   * from a distance, and each is the cheap mistake it invites:
   *
   *  - Unstop publishes `Allow: /api/public/*` and then answers 403 there.
   *  - HackerEarth hands over a working JSON feed and forbids its reuse.
   *  - HackerRank has no job board at all, which is easy to miss because
   *    the company is obviously in the hiring business.
   */
  check(
    "a robots.txt allowance the server then refuses is not access",
    coverageStatus(SOURCE_CATALOG.find((s) => s.id === "unstop")!, quiet) ===
      "blocked",
  );
  check(
    "and the 403 is on record, not just the conclusion",
    SOURCE_BLOCKERS.unstop!.reason.includes("403") &&
      SOURCE_BLOCKERS.unstop!.reason.includes("Allow: /api/public/*"),
  );
  check(
    "with the evasion explicitly ruled out rather than left open",
    SOURCE_BLOCKERS.unstop!.nextAction.includes("Do not look for a User-Agent"),
  );

  check(
    "a working public feed is still blocked when the terms forbid reuse",
    coverageStatus(
      SOURCE_CATALOG.find((s) => s.id === "hackerearth")!,
      quiet,
    ) === "partnership-required",
  );
  check(
    "and the clause that decides it is quoted",
    SOURCE_BLOCKERS.hackerearth!.reason.includes(
      "internal business purposes",
    ),
  );
  check(
    "a source blocked only by its terms is recorded as worth asking",
    SOURCE_BLOCKERS.hackerearth!.nextAction.includes("permission"),
  );

  check(
    "a platform with no public job board says so rather than implying a feed",
    SOURCE_BLOCKERS.hackerrank!.reason.includes("no public job board"),
  );
  check(
    "and separates the two halves, since they fail differently",
    SOURCE_BLOCKERS.hackerrank!.reason.includes("/contests/"),
  );

  for (const id of ["unstop", "hackerearth", "hackerrank"]) {
    const meta = SOURCE_CATALOG.find((s) => s.id === id)!;
    check(`${id} is not claimed to be implemented`, meta.kind === "PLACEHOLDER");
    check(`${id} is not enabled`, meta.enabledByDefault === false);
    check(`${id} is not implemented in its blocker`, SOURCE_BLOCKERS[id]!.implemented === false);
  }

  // A live source must still have to earn it with rows.
  const greenhouse = SOURCE_CATALOG.find((s) => s.id === "greenhouse")!;
  check(
    "a connector with no listings is never live",
    coverageStatus(greenhouse, quiet) === "partial",
  );
  check(
    "a connector with listings and a clean sync is live",
    coverageStatus(greenhouse, {
      boardsRegistered: 3,
      listingsLive: 10,
      lastSuccessfulSyncAt: past(1),
      lastFailureAt: null,
    }) === "live",
  );
  check(
    "a configured source still has to produce rows to be live",
    coverageStatus(
      SOURCE_CATALOG.find((s) => s.id === "kaggle")!,
      { ...quiet, credentialsPresent: true },
    ) === "partial",
  );
}

async function credentials() {
  section("The credential check never handles values");

  const mod = await import("../src/server/sources/credentials");
  const before = process.env.SERPAPI_KEY;

  delete process.env.SERPAPI_KEY;
  check("an unset variable reads as missing", mod.credentialsPresent("serpapi") === false);
  check(
    "and is named so an operator knows which one",
    mod.missingCredentials("serpapi").includes("SERPAPI_KEY"),
  );

  // A variable set to the empty string is a deployment mistake, not a key.
  process.env.SERPAPI_KEY = "   ";
  check(
    "a blank variable is missing, not configured",
    mod.credentialsPresent("serpapi") === false,
  );

  process.env.SERPAPI_KEY = "test-value-not-a-real-key";
  check("a set variable reads as present", mod.credentialsPresent("serpapi") === true);
  check(
    "nothing missing is reported once it is set",
    mod.missingCredentials("serpapi").length === 0,
  );

  // Kaggle needs two: one is not enough.
  const ku = process.env.KAGGLE_USERNAME;
  const kk = process.env.KAGGLE_KEY;
  process.env.KAGGLE_USERNAME = "someone";
  delete process.env.KAGGLE_KEY;
  check(
    "a source needing two variables is not configured by one",
    mod.credentialsPresent("kaggle") === false,
    mod.missingCredentials("kaggle").join(", "),
  );

  check(
    "a source needing no credentials reports null, not false",
    mod.credentialsPresent("greenhouse") === null,
  );

  if (before === undefined) delete process.env.SERPAPI_KEY;
  else process.env.SERPAPI_KEY = before;
  if (ku === undefined) delete process.env.KAGGLE_USERNAME;
  else process.env.KAGGLE_USERNAME = ku;
  if (kk === undefined) delete process.env.KAGGLE_KEY;
  else process.env.KAGGLE_KEY = kk;
}

/* ------------------------------------------------------------------ *
 * The Kaggle connector
 * ------------------------------------------------------------------ */

async function kaggle() {
  section("Kaggle: credentials");

  const user = process.env.KAGGLE_USERNAME;
  const key = process.env.KAGGLE_KEY;
  delete process.env.KAGGLE_USERNAME;
  delete process.env.KAGGLE_KEY;

  let threw = false;
  try {
    await kaggleConnector.fetchJobs(ctx(scripted([[]])));
  } catch {
    threw = true;
  }
  check(
    "without credentials it throws rather than returning zero jobs",
    threw,
    "an empty result would read as every competition closing at once",
  );

  const probe = await kaggleConnector.probeBoard!("competitions", scripted([[]]));
  check("and probing says why", probe.ok === false && /KAGGLE_/.test(probe.reason ?? ""));

  process.env.KAGGLE_USERNAME = "verify";
  process.env.KAGGLE_KEY = "verify-key";

  section("Kaggle: what it publishes");
  {
    const http = scripted([[competition()]]);
    const { jobs } = await kaggleConnector.fetchJobs(ctx(http));
    const job = jobs[0] as RawJob;
    check("an open competition becomes one listing", jobs.length === 1);
    check(
      "the original Kaggle URL is preserved, not rebuilt",
      job?.externalUrl === "https://www.kaggle.com/competitions/titanic-redux" &&
        job?.applicationUrl === job?.externalUrl,
    );
    check("the stated deadline is carried through", Boolean(job?.deadline));
    check(
      "the host is named rather than invented",
      job?.companyName === "Kaggle",
    );
    check(
      "the reward is reproduced verbatim, not parsed to a number",
      (job?.descriptionText ?? "").includes("Reward: Knowledge."),
    );
    check(
      "the request authenticates",
      http.calls.length > 0 && http.calls[0]!.includes("/competitions/list"),
    );
  }

  section("Kaggle: what it refuses to publish");
  {
    const { jobs, warnings } = await kaggleConnector.fetchJobs(
      ctx(scripted([[competition({ deadline: undefined })]])),
    );
    check("a competition with no stated deadline is skipped", jobs.length === 0);
    check(
      "and the skip is reported rather than silent",
      warnings.some((w) => w.includes("no deadline")),
      warnings.join(" | "),
    );
  }
  {
    const { jobs, warnings } = await kaggleConnector.fetchJobs(
      ctx(scripted([[competition({ deadline: past(5) })]])),
    );
    check("a closed competition is not published", jobs.length === 0);
    check(
      "and is counted as closed, not as missing data",
      warnings.some((w) => w.includes("closed")),
    );
  }
  {
    const { jobs } = await kaggleConnector.fetchJobs(
      ctx(scripted([[competition({ title: undefined }), competition({ ref: undefined })]])),
    );
    check("a malformed record is dropped, not half-published", jobs.length === 0);
  }
  {
    const { jobs } = await kaggleConnector.fetchJobs(
      ctx(scripted([[competition({ deadline: "not-a-date" })]])),
    );
    check("an unparseable deadline is treated as absent", jobs.length === 0);
  }

  section("Kaggle: paging and failure");
  {
    // Two full pages then a short one: the loop must take all three.
    const http = scripted([fullPage(1), fullPage(2), [competition({ id: 999, ref: "last" })]]);
    const { jobs } = await kaggleConnector.fetchJobs(ctx(http));
    check("it follows pages until a short one", jobs.length === 41, `${jobs.length} jobs`);
    check("and asks for each page once", http.calls.length === 3, `${http.calls.length} calls`);
  }
  {
    const http = scripted([[]]);
    const { jobs } = await kaggleConnector.fetchJobs(ctx(http));
    check("an empty feed yields nothing and does not throw", jobs.length === 0);
    check("and stops after one page", http.calls.length === 1);
  }
  {
    // Kaggle reports errors as an object, not an array.
    const { jobs } = await kaggleConnector.fetchJobs(
      ctx(scripted([{ message: "Too Many Requests" }])),
    );
    check(
      "a rate-limit body is treated as the end of results, not a crash",
      jobs.length === 0,
    );
  }
  {
    const http = scripted([fullPage(1), fullPage(2)]);
    const { jobs } = await kaggleConnector.fetchJobs(ctx(http, 5));
    check("the limit is respected", jobs.length <= 5, `${jobs.length} jobs`);
  }
  {
    const failing: HttpClient = {
      async getJson() {
        throw new Error("network down");
      },
      async getText() {
        throw new Error("network down");
      },
    };
    let propagated = false;
    try {
      await kaggleConnector.fetchJobs(ctx(failing));
    } catch {
      propagated = true;
    }
    check("a network failure propagates rather than looking like an empty feed", propagated);
  }

  section("Kaggle: board validation");
  check(
    "the one real board is accepted",
    kaggleConnector.validateBoard("competitions").ok,
  );
  check(
    "a company name is rejected with a reason",
    kaggleConnector.validateBoard("google").ok === false,
  );

  if (user === undefined) delete process.env.KAGGLE_USERNAME;
  else process.env.KAGGLE_USERNAME = user;
  if (key === undefined) delete process.env.KAGGLE_KEY;
  else process.env.KAGGLE_KEY = key;
}

/* ------------------------------------------------------------------ *
 * Discovery feeds ingestion
 * ------------------------------------------------------------------ */

async function discoveryPromotion() {
  section("Discovery leads become real boards");

  const { MemoryIngestionStore } = await import(
    "../src/server/ingestion/store/memory-store"
  );
  const store = new MemoryIngestionStore();

  /*
   * Graded evidence, because promotion now requires it: an exact name
   * match on an ATS with an approved access policy. A lead carrying only
   * a search-result snippet is held for review instead, which is checked
   * at the end of this section.
   */
  const lead = {
    name: "Acme",
    careersUrl: "https://boards.greenhouse.io/acme",
    detectedAts: "greenhouse",
    detectedBoardId: "acme",
    confidence: 0.95,
    discoveredVia: "serpapi",
    evidence: {
      grade: "exact",
      method: "serpapi",
      probe: "greenhouse board \"acme\" answered with 12 live posting(s)",
      jobCount: 12,
      boardUrl: "https://job-boards.greenhouse.io/acme",
      authorization: "APPROVED",
      authorizationDetail: "Approved for public-api access.",
      checkedAt: new Date().toISOString(),
    },
  };

  const first = await store.recordDiscoveredCompany(lead);
  check("recording a lead returns its id", Boolean(first.id));
  check("a new lead is not already promoted", first.promotedAt === null);

  const board = await store.promoteDiscoveredCompany(first.id);
  check("a verified lead promotes to a board", board !== null, board?.boardIdentifier);
  check(
    "the board lands on the detected ATS, not on the discovery source",
    board?.sourceId === "greenhouse",
  );

  /*
   * The duplicate guard. Discovery reruns constantly and finds the same
   * companies again; a second board for one careers URL would double every
   * listing that company posts.
   */
  const second = await store.recordDiscoveredCompany(lead);
  check("rediscovering the same company returns the same lead", second.id === first.id);
  check(
    "and reports it as already promoted, so no second board is made",
    second.promotedAt !== null,
  );

  const boards = await store.listBoards("greenhouse");
  check(
    "exactly one board exists for the company",
    boards.filter((b) => b.boardIdentifier === "acme").length === 1,
    `${boards.length} board(s)`,
  );

  const incomplete = await store.recordDiscoveredCompany({
    ...lead,
    careersUrl: "https://example.com/careers",
    detectedAts: undefined,
    detectedBoardId: undefined,
  });
  check(
    "a lead with no detected board does not promote",
    (await store.promoteDiscoveredCompany(incomplete.id)) === null,
  );

  /*
   * A search engine finding a careers page proves the page exists, not
   * that the board behind it is this company's. Leads of that shape — the
   * ones the SerpAPI and Reddit discovery paths produce — are held.
   */
  const ungraded = await store.recordDiscoveredCompany({
    ...lead,
    name: "Beta",
    careersUrl: "https://boards.greenhouse.io/beta",
    detectedBoardId: "beta",
    evidence: "site:boards.greenhouse.io",
  });
  let held: unknown = null;
  try {
    await store.promoteDiscoveredCompany(ungraded.id);
  } catch (error) {
    held = error;
  }
  check(
    "a lead carrying only a search snippet is held, not promoted",
    held instanceof Error && held.name === "PromotionBlockedError",
    held instanceof Error ? held.message : String(held),
  );
  const afterHold = await store.listBoards("greenhouse");
  check(
    "and no board was registered for it",
    afterHold.every((b) => b.boardIdentifier !== "beta"),
  );
}

/* ------------------------------------------------------------------ *
 * The National Scholarship Portal
 * ------------------------------------------------------------------ */

/**
 * The portal's real markup, reduced to the parts the parser reads.
 *
 * Copied in shape from the live page on 2026-12-15 — accordion heading
 * per ministry, `row mb-4` per scheme, an `h6` title, date pills and a
 * guidelines link. The scheme names are the real ones, because the two
 * things that broke here were caused by real names: the AICTE prefix and
 * the Degree/Diploma suffix.
 */
function nspFixture(): string {
  const row = (
    title: string,
    opens: string | null,
    till: string | null,
    pdf = "AICTE_1.pdf",
  ) => `
    <div class="row mb-4 border-1 border-bottom">
      <div class="col-md-10">
        <h6> ${title}</h6><br>
        ${opens ? `<span class="pill">Scheme  Open from : ${opens} </span>` : ""}
        ${till ? `<span class="pill">Student Application  Open till : ${till} </span>` : ""}
        <span class="pill">Institute Verification Open till:15-01-2027 </span>
        <a href="https://scholarships.gov.in/public/schemeGuidelines/${pdf}">Guidelines</a>
      </div>
    </div>`;

  return `<html><body>
    <button class="accordion-button collapsed" type="button">Ministry of Home Affairs</button>
    ${row("Prime Minister'S Scholarship Scheme For Wards Of States/UTs  Police Personnel Martyred During Terror/Naxal Attacks (Merit Based Scheme)", "01-06-2026", "31-12-2026", "PMSS.pdf")}
    ${row("Prime Minister'S Scholarship Scheme For Central Armed Police Forces And Assam Rifles (Merit Based Scheme)", "01-06-2026", "31-12-2026", "PMSS.pdf")}
    <button class="accordion-button collapsed" type="button">All India Council For Technical Education</button>
    ${row("AICTE - Pragati Scholarship Scheme For Girl Students ( Technical Degree)", "01-06-2026", "31-12-2026")}
    ${row("AICTE - Pragati Scholarship Scheme For Girl Students ( Technical Diploma)", "01-06-2026", "31-12-2026")}
    ${row("AICTE - Scheme With No Student Deadline (Merit Based Scheme)", "01-06-2026", null)}
    ${row("AICTE - Pragati Scholarship Scheme For Girl Students ( Technical Degree)", "01-06-2026", "31-12-2026")}
  </body></html>`;
}

async function nsp() {
  const { parseSchemes, parseIndianDate, schemeId, nspConnector } =
    await import("../src/server/ingestion/connectors/nsp");

  section("NSP: dates are parsed, never guessed");
  /*
   * The bug this guards against is silent and five months wide: NSP
   * writes DD-MM-YYYY, and `new Date("01-06-2026")` reads that as 6
   * January in some runtimes and 1 June in others.
   */
  check(
    "DD-MM-YYYY is read as day-month-year",
    parseIndianDate("01-06-2026")?.slice(0, 10) === "2026-06-01",
    parseIndianDate("01-06-2026") ?? "null",
  );
  check(
    "a day past the end of the month is rejected, not rolled forward",
    parseIndianDate("31-02-2026") === null,
  );
  check("a 13th month is rejected", parseIndianDate("01-13-2026") === null);
  check("rubbish is rejected", parseIndianDate("soon") === null);
  check(
    "midday UTC, so a timezone shift cannot move the date",
    parseIndianDate("01-06-2026")?.includes("T12:00") === true,
  );

  section("NSP: scheme identity");
  const degree = "AICTE - Pragati Scholarship Scheme For Girl Students ( Technical Degree) And Some More Words To Push This Title Past The Truncation Limit";
  const diploma = degree.replace("Degree", "Diploma");
  check(
    "two long titles differing late still get different ids",
    schemeId(degree) !== schemeId(diploma),
  );
  check("ids stay url-safe", /^[a-z0-9-]+$/.test(schemeId(degree)));
  check(
    "a short title is left unhashed and readable",
    schemeId("AICTE - Saksham Scholarship") === "aicte-saksham-scholarship",
  );

  section("NSP: parsing the portal");
  const html = nspFixture();
  const schemes = parseSchemes(html);
  check("every scheme row is found", schemes.length === 6, `${schemes.length}`);
  check(
    "each scheme is attributed to the ministry it sits under",
    schemes[0]?.ministry === "Ministry of Home Affairs" &&
      schemes[2]?.ministry === "All India Council For Technical Education",
    `${schemes[0]?.ministry} / ${schemes[2]?.ministry}`,
  );
  check(
    "the student deadline is taken, not the institute verification date",
    schemes[0]?.deadline?.slice(0, 10) === "2026-12-31",
    schemes[0]?.deadline ?? "null",
  );
  check(
    "a scheme with no student deadline parses with none rather than inventing one",
    schemes[4]?.deadline === null,
  );
  check(
    "the official guidelines link is kept",
    schemes[0]?.guidelinesUrl?.endsWith("PMSS.pdf") === true,
  );
  check(
    "the apostrophe in the real scheme name survives decoding",
    schemes[0]?.title.includes("Minister'S") === true,
  );

  section("NSP: what reaches the catalogue");
  const http: HttpClient = {
    async getJson<T>(): Promise<T> {
      throw new Error("unused");
    },
    async getText() {
      return html;
    },
  };
  const { jobs, warnings } = await nspConnector.fetchJobs({
    board: { boardIdentifier: "schemes" },
    http,
    logger: silent,
    limit: 500,
  });

  check(
    "a scheme with no stated deadline is not published",
    jobs.every((j) => Boolean(j.deadline)),
  );
  check(
    "and the skip is reported",
    warnings.some((w) => w.includes("no student application deadline")),
  );
  check(
    "a scheme listed twice on the page is kept once",
    jobs.length === 4,
    `${jobs.length} listings from 6 rows (1 undated, 1 repeat)`,
  );
  check(
    "and the repeat is reported rather than silently dropped",
    warnings.some((w) => w.includes("more than once")),
  );
  check(
    "every listing is marked as India",
    jobs.every((j) => j.country === "India"),
  );
  check(
    "the administering body is the company, not the portal",
    jobs[0]?.companyName === "Ministry of Home Affairs",
  );
  check(
    "the scheme's own document is the external URL",
    jobs[0]?.externalUrl.endsWith("PMSS.pdf") === true,
  );
  check(
    "applications point at the portal, which is where they are made",
    jobs[0]?.applicationUrl === "https://scholarships.gov.in/All-Scholarships",
  );
  check(
    "NSP is credited on every listing, as its copyright policy requires",
    jobs.every((j) =>
      (j.descriptionText ?? "").includes("Source: National Scholarship Portal"),
    ),
  );
  check(
    "no description copies NSP prose — they are built from the facts",
    jobs.every((j) => (j.descriptionText ?? "").includes("administered by")),
  );

  section("NSP: when the portal changes shape");
  {
    const empty: HttpClient = {
      async getJson<T>(): Promise<T> {
        throw new Error("unused");
      },
      async getText() {
        return "<html><body><p>Site under maintenance</p></body></html>";
      },
    };
    let threw = false;
    try {
      await nspConnector.fetchJobs({
        board: { boardIdentifier: "schemes" },
        http: empty,
        logger: silent,
        limit: 500,
      });
    } catch {
      threw = true;
    }
    /*
     * The mass-closure guard. An empty success would tell the lifecycle
     * pass that every government scholarship closed at once, and this is
     * the only source carrying any.
     */
    check("a markup change throws rather than reporting zero schemes", threw);

    const probe = await nspConnector.probeBoard!("schemes", empty);
    check("and a probe reports the board unhealthy", probe.ok === false);
  }

  check(
    "the one real board is accepted",
    nspConnector.validateBoard("schemes").ok,
  );
  check(
    "an institution name is rejected",
    nspConnector.validateBoard("iit-bombay").ok === false,
  );
}

/* ------------------------------------------------------------------ *
 * Self-identifying sources
 * ------------------------------------------------------------------ */

async function selfIdentifyingDedupe() {
  section("A portal's listings never merge into each other");

  const { buildIndex, findDuplicate, indexJob } = await import(
    "../src/server/ingestion/dedupe"
  );
  const { normalizeBatch } = await import("../src/server/ingestion/normalize");

  const raw = (title: string, company: string) => ({
    externalId: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    externalUrl: "https://scholarships.gov.in/All-Scholarships",
    applicationUrl: "https://scholarships.gov.in/All-Scholarships",
    title,
    companyName: company,
    country: "India",
    location: "India",
    deadline: future(30),
    raw: {},
  });

  const { jobs } = normalizeBatch(
    [
      raw("AICTE - Pragati Scholarship Scheme For Girl Students ( Technical Degree)", "All India Council For Technical Education"),
      raw("AICTE - Pragati Scholarship Scheme For Girl Students ( Technical Diploma)", "All India Council For Technical Education"),
      raw("AICTE - Saksham Scholarship Scheme ( Technical Degree)", "All India Council For Technical Education"),
    ],
    { defaultType: "SCHOLARSHIP" },
  );
  check("the three schemes normalise", jobs.length === 3, `${jobs.length}`);

  /*
   * Proof that the heuristics really would have collapsed them: without
   * the flag, scheme two matches scheme one.
   */
  {
    const index = buildIndex([]);
    indexJob(index, jobs[0]!, "opp-1");
    const naive = findDuplicate(jobs[1]!, index, undefined);
    check(
      "without the flag they would have been merged",
      naive !== null,
      naive?.reason,
    );
  }

  {
    const index = buildIndex([]);
    const options = { selfIdentifying: true };
    indexJob(index, jobs[0]!, "opp-1", options);

    check(
      "with it, the second scheme is its own opportunity",
      findDuplicate(jobs[1]!, index, undefined, options) === null,
    );
    check(
      "and so is the third",
      findDuplicate(jobs[2]!, index, undefined, options) === null,
    );
    check(
      "the portal's apply page is kept out of the URL index",
      index.byUrl.size === 0,
    );
    check(
      "but the scheme is still indexed by slug, so another publisher can merge in",
      index.bySlug.size === 1,
    );
    check(
      "re-fetching the same scheme still resolves by external id",
      findDuplicate(jobs[0]!, index, "opp-1", options)?.reason === "external-id",
    );
  }

  section("Ordinary sources are untouched");
  {
    /*
     * Greenhouse alone relies on URL matching to merge 3,151
     * multi-location postings. Weakening it globally to fix a portal
     * would have split every one of those.
     */
    const { jobs: boardJobs } = normalizeBatch(
      [
        {
          externalId: "1",
          externalUrl: "https://boards.greenhouse.io/acme/jobs/1",
          applicationUrl: "https://boards.greenhouse.io/acme/apply/1",
          title: "Senior Engineer",
          companyName: "Acme",
          location: "Bengaluru, India",
          raw: {},
        },
        {
          externalId: "2",
          externalUrl: "https://boards.greenhouse.io/acme/jobs/2",
          applicationUrl: "https://boards.greenhouse.io/acme/apply/1",
          title: "Senior Engineer (Remote)",
          companyName: "Acme",
          location: "Bengaluru, India",
          raw: {},
        },
      ],
      { defaultType: "FULL_TIME" },
    );
    const index = buildIndex([]);
    indexJob(index, boardJobs[0]!, "opp-a");
    const match = findDuplicate(boardJobs[1]!, index, undefined);
    check(
      "a job board still merges two postings sharing an apply page",
      match?.reason === "application-url",
      match?.reason,
    );
  }
}

/* ------------------------------------------------------------------ *
 * Resolving an employer to its own ATS board
 * ------------------------------------------------------------------ */

async function boardProbe() {
  const { candidateSlugs, probeCompany } = await import(
    "../src/server/ingestion/discovery/board-probe"
  );

  section("Guessing a board token from a company name");
  const slugs = candidateSlugs("Zoho Corporation Private Limited");
  check(
    "the exact normalised name is tried first",
    slugs[0] === "zohocorporationprivatelimited",
    slugs[0],
  );
  check(
    "corporate suffixes are peeled back to the real brand",
    slugs.includes("zoho"),
    slugs.join(", "),
  );
  check(
    "an ampersand becomes a word rather than vanishing",
    candidateSlugs("Johnson & Johnson")[0] === "johnsonandjohnson",
    candidateSlugs("Johnson & Johnson")[0],
  );
  check("nothing comes of an empty name", candidateSlugs("   ").length === 0);
  check(
    "no duplicates, so a one-word company is probed once",
    new Set(candidateSlugs("Swiggy")).size === candidateSlugs("Swiggy").length,
  );

  /** A Greenhouse that only knows about the boards it is given. */
  const greenhouseWith = (boards: Record<string, number>): HttpClient => ({
    async getJson<T>(url: string): Promise<T> {
      const slug = /boards\/([^/]+)\/jobs/.exec(url)?.[1];
      const count = slug ? boards[slug] : undefined;
      if (count === undefined) throw new Error("404 Not Found");
      return {
        jobs: Array.from({ length: count }, (_, i) => ({ id: i })),
      } as T;
    },
    async getText() {
      throw new Error("unused");
    },
  });

  section("Verifying the guess against the ATS itself");
  {
    const outcome = await probeCompany(
      "Postman",
      greenhouseWith({ postman: 12 }),
      { sources: ["greenhouse"] },
    );
    check(
      "an exact name that resolves is accepted outright",
      outcome.accepted?.boardIdentifier === "postman" &&
        outcome.accepted?.exact === true,
      outcome.accepted?.evidence,
    );
    check(
      "and the live posting count is carried as the evidence",
      outcome.accepted?.jobCount === 12,
    );
  }

  {
    /*
     * The attribution trap. "zoho" is a plausible token for Zoho
     * Corporation, but board tokens are first-come-first-served, so a hit
     * on a shortened name is not proof of ownership. It is reported for a
     * human to confirm, never registered automatically.
     */
    const outcome = await probeCompany(
      "Zoho Corporation",
      greenhouseWith({ zoho: 7 }),
      { sources: ["greenhouse"] },
    );
    check(
      "a hit on a shortened name is NOT auto-accepted",
      outcome.accepted === null,
    );
    check(
      "it is surfaced for review instead of being discarded",
      outcome.review.some((r) => r.boardIdentifier === "zoho"),
      outcome.review.map((r) => r.boardIdentifier).join(", "),
    );
    check(
      "and it is marked as inexact so the reviewer knows why",
      outcome.review.every((r) => r.exact === false),
    );
  }

  {
    /*
     * Several ATSs answer 200 with an empty array for tokens that do not
     * exist, so an empty board cannot be told apart from a wrong guess —
     * and would contribute nothing even if it were right.
     */
    const outcome = await probeCompany(
      "Postman",
      greenhouseWith({ postman: 0 }),
      { sources: ["greenhouse"] },
    );
    check(
      "a board with no live postings is never accepted",
      outcome.accepted === null && outcome.review.length === 0,
    );
  }

  {
    const outcome = await probeCompany("Nowhere Inc", greenhouseWith({}), {
      sources: ["greenhouse"],
    });
    check(
      "a company with no board resolves to nothing, without throwing",
      outcome.accepted === null && outcome.review.length === 0,
    );
    check(
      "and the attempts are counted, so a sweep can be audited",
      outcome.attempted > 0,
      `${outcome.attempted} probe(s)`,
    );
  }

  {
    const exploding: HttpClient = {
      async getJson<T>(): Promise<T> {
        throw new Error("ECONNRESET");
      },
      async getText() {
        throw new Error("unused");
      },
    };
    const outcome = await probeCompany("Postman", exploding, {
      sources: ["greenhouse"],
    });
    check(
      "a network failure during a probe is a dead slug, not a crash",
      outcome.accepted === null,
    );
  }
}

/* ------------------------------------------------------------------ *
 * Remote OK and Hack Club
 * ------------------------------------------------------------------ */

function jsonClient(payload: unknown): HttpClient {
  return {
    async getJson<T>(): Promise<T> {
      return payload as T;
    },
    async getText() {
      throw new Error("unused");
    },
  };
}

async function remoteOk() {
  const { remoteOkConnector } = await import(
    "../src/server/ingestion/connectors/remoteok"
  );

  section("Remote OK: the legal notice is not a job");
  /*
   * The feed's first element is their terms, not a posting. Publishing it
   * would put a licence notice in the catalogue with a title like "API
   * Terms of Service".
   */
  const feed = [
    { last_updated: 1, legal: "API Terms of Service: Please link back..." },
    {
      id: "1",
      position: "Backend Engineer",
      company: "Acme",
      url: "https://remoteOK.com/remote-jobs/1",
      apply_url: "https://acme.example/apply/1",
      location: "US Only",
      date: "2026-12-14T01:40:09+00:00",
      description: "<p>Build things.</p>",
      salary_min: 0,
      salary_max: 0,
    },
    {
      id: "2",
      position: "Support Engineer",
      company: "Globex",
      url: "https://remoteOK.com/remote-jobs/2",
      location: "Bengaluru",
      salary_min: 100000,
      salary_max: 150000,
    },
    {
      id: "3",
      position: "Designer",
      company: "Initech",
      url: "https://remoteOK.com/remote-jobs/3",
      location: "Worldwide",
    },
    // Unusable: no company.
    { id: "4", position: "Ghost Role", url: "https://remoteOK.com/4" },
  ];

  const { jobs, warnings } = await remoteOkConnector.fetchJobs({
    board: { boardIdentifier: "all" },
    http: jsonClient(feed),
    logger: silent,
    limit: 100,
  });

  check("the legal notice is not published", jobs.length === 3, `${jobs.length} job(s)`);
  check(
    "no listing is titled after their terms",
    jobs.every((j) => !/terms of service/i.test(j.title)),
  );
  check(
    "an entry with no company is skipped and reported",
    warnings.some((w) => w.includes("skipped")),
    warnings[0],
  );

  section("Remote OK: eligibility is never guessed");
  const usOnly = jobs.find((j) => j.externalId === "1")!;
  const bengaluru = jobs.find((j) => j.externalId === "2")!;
  const worldwide = jobs.find((j) => j.externalId === "3")!;

  check(
    "a US-only role is not given a country",
    usOnly.country === undefined,
    String(usOnly.country),
  );
  /*
   * The rule this pins: remote does not mean India-eligible. A "US Only"
   * posting is a role an Indian applicant cannot take, and must never be
   * labelled India just because it is remote.
   */
  check(
    "and is certainly not labelled India",
    usOnly.country !== "India" && usOnly.location === "US Only",
  );
  check(
    "the restriction is carried into the description so a reader sees it",
    (usOnly.descriptionText ?? "").includes("open to: US Only"),
  );
  check(
    "a real city is passed through for normalisation to resolve",
    bengaluru.location === "Bengaluru" && bengaluru.country === undefined,
  );
  check(
    "a worldwide role is spelled out, not left blank",
    worldwide.location === "Worldwide (remote)",
  );
  check(
    "every listing is marked remote",
    jobs.every((j) => j.workMode === "remote"),
  );

  section("Remote OK: their terms are honoured structurally");
  check(
    "the Remote OK listing URL is kept, which is the link-back they require",
    jobs.every((j) => j.externalUrl.includes("remoteOK.com")),
  );
  check(
    "Remote OK is credited on every listing",
    jobs.every((j) => (j.descriptionText ?? "").includes("Source: Remote OK")),
  );
  check(
    "the employer's own apply URL wins when given",
    usOnly.applicationUrl === "https://acme.example/apply/1",
  );
  check(
    "and the listing URL is used when it is not",
    worldwide.applicationUrl === "https://remoteOK.com/remote-jobs/3",
  );

  check(
    "a zero salary range is not quoted as if it were pay",
    !(usOnly.descriptionText ?? "").includes("0–0"),
  );
  check(
    "a real salary range is quoted",
    (bengaluru.descriptionText ?? "").includes("100000–150000"),
  );

  section("Remote OK: a broken feed is not an empty one");
  {
    let threw = false;
    try {
      await remoteOkConnector.fetchJobs({
        board: { boardIdentifier: "all" },
        http: jsonClient([]),
        logger: silent,
        limit: 100,
      });
    } catch {
      threw = true;
    }
    check("an empty feed throws rather than closing every job", threw);
  }
  {
    let threw = false;
    try {
      await remoteOkConnector.fetchJobs({
        board: { boardIdentifier: "all" },
        http: jsonClient([{ legal: "terms" }]),
        logger: silent,
        limit: 100,
      });
    } catch {
      threw = true;
    }
    check("a feed carrying only the notice throws too", threw);
  }
  check(
    "the single feed is the only board",
    remoteOkConnector.validateBoard("all").ok &&
      !remoteOkConnector.validateBoard("india").ok,
  );
}

async function hackClub() {
  const { hackClubConnector } = await import(
    "../src/server/ingestion/connectors/hackclub"
  );

  const soon = new Date(Date.now() + 20 * 86_400_000).toISOString();
  const ended = new Date(Date.now() - 20 * 86_400_000).toISOString();

  const events = [
    {
      id: "a1",
      name: "Delhi Hacks",
      website: "https://delhihacks.example",
      start: soon,
      end: soon,
      city: "New Delhi",
      country: "India",
      countryCode: "IN",
      virtual: false,
      hybrid: false,
    },
    {
      id: "a2",
      name: "Online Jam",
      website: "https://jam.example",
      start: soon,
      virtual: true,
      hybrid: false,
    },
    // Already ran.
    {
      id: "a3",
      name: "Last Year's Hack",
      website: "https://old.example",
      start: ended,
      city: "Pune",
      country: "India",
    },
    // No website to apply at.
    { id: "a4", name: "Rumoured Hack", start: soon },
  ];

  section("Hack Club: only events that have not happened yet");
  const { jobs, warnings } = await hackClubConnector.fetchJobs({
    board: { boardIdentifier: "upcoming" },
    http: jsonClient(events),
    logger: silent,
    limit: 100,
  });

  check("a finished hackathon is not an opportunity", jobs.length === 2, `${jobs.length}`);
  check(
    "and the skip is reported",
    warnings.some((w) => w.includes("already started or finished")),
  );
  check(
    "an event with no website is skipped, not given a guessed link",
    warnings.some((w) => w.includes("no usable name, website or start date")),
  );

  const delhi = jobs.find((j) => j.externalId === "a1")!;
  const online = jobs.find((j) => j.externalId === "a2")!;

  section("Hack Club: who hosts what");
  /*
   * The directory lists events; it does not run them. Crediting Hack Club
   * as the organiser would attribute hundreds of student events to a
   * non-profit that had nothing to do with them.
   */
  check(
    "the organiser's event is not attributed to Hack Club",
    delhi.companyName !== "Hack Club" && delhi.companyName === "Delhi Hacks",
  );
  check(
    "registration goes to the event's own site",
    delhi.applicationUrl === "https://delhihacks.example",
  );
  check(
    "an in-person event keeps its city and country",
    delhi.country === "India" && delhi.location === "New Delhi, India",
  );
  check("and is marked onsite", delhi.workMode === "onsite");
  check(
    "an online event claims no country",
    online.country === undefined && online.location === "Online",
  );
  check("and is marked remote", online.workMode === "remote");
  check(
    "the start date is the deadline, since entries closing is not published",
    delhi.deadline === soon,
  );
  check(
    "Hack Club is credited as the directory",
    jobs.every((j) => (j.descriptionText ?? "").includes("hackathons.hackclub.com")),
  );

  section("Hack Club: feed health");
  {
    let threw = false;
    try {
      await hackClubConnector.fetchJobs({
        board: { boardIdentifier: "upcoming" },
        http: jsonClient([]),
        logger: silent,
        limit: 100,
      });
    } catch {
      threw = true;
    }
    check("an empty feed throws rather than cancelling every hackathon", threw);
  }
  check(
    "both documented feeds are accepted",
    hackClubConnector.validateBoard("upcoming").ok &&
      hackClubConnector.validateBoard("all").ok,
  );
  check(
    "an invented feed is rejected",
    !hackClubConnector.validateBoard("india").ok,
  );
}

/* ------------------------------------------------------------------ *
 * FSSAI internship scheme
 * ------------------------------------------------------------------ */

/** The live metadata's shape, reduced to what the connector reads. */
function fssaiMeta(over: Record<string, unknown> = {}) {
  return {
    places: [
      { id: "1", label: "HQ New Delhi", active: true },
      { id: "2", label: "NRO Ghaziabad", active: true },
      { id: "6", label: "NFL Ghaziabad", active: true },
      { id: "9", label: "FSSAI (NER), Guwahati", active: false },
    ],
    departments: [
      { id: "1", label: "Science & Standards", active: true, placeId: "1" },
      { id: "10", label: "IT", active: true, placeId: "1" },
      { id: "4", label: "FSMS", active: false, placeId: "1" },
      {
        id: "12",
        label: "Food Imports Clearance and Licensing",
        active: true,
        placeId: "2",
      },
      { id: "16", label: "Food Sampling & Testing", active: true, placeId: "6" },
    ],
    criteria: [
      { id: "1", label: "Pursuing Post Graduate Degree/B.Tech/BE ... in Chemistry or Biochemistry or Food Technology." },
      { id: "4", label: "B.E. / B.Tech (only 3rd and 4th year students, not 2nd or 1st year) in Computer Science/Information Technology, Software Engineering or related stream." },
      { id: "8", label: "Any Other." },
    ],
    month: "Jan",
    year: "2027",
    openingDate: "2026-12-14",
    closingDate: "2026-12-23",
    open: true,
    intakeState: "open",
    intakeMessage: "Applications are open until 2026-12-23, 11:59 PM India time.",
    advertisementVersion:
      "415c66e299dc3e19c99b3f8a88883312bb3badafd5bdc7f34bb6024ed411875d",
    helpEmail: "internship-fssai@fssai.gov.in",
    ...over,
  };
}

async function fssai() {
  const { fssaiConnector, parsePortalDate, intakeId, toJob } = await import(
    "../src/server/ingestion/connectors/fssai"
  );

  section("FSSAI: the closing instant");
  /*
   * The portal states its cut-off as 11:59 PM India time. Treating the
   * date as midnight UTC would close the listing five and a half hours
   * early and, for an applicant in India, on the previous day.
   */
  check(
    "a closing date runs to the end of the day in India, not in UTC",
    parsePortalDate("2026-12-23", true) === "2026-12-23T18:29:59.000Z",
    String(parsePortalDate("2026-12-23", true)),
  );
  check(
    "an opening date starts at midnight India time",
    parsePortalDate("2026-12-14")?.startsWith("2026-12-13T18:30") === true,
    String(parsePortalDate("2026-12-14")),
  );
  check("a malformed date is rejected", parsePortalDate("23-12-2026") === null);
  check("a missing date is rejected", parsePortalDate(undefined) === null);
  check("an impossible month is rejected", parsePortalDate("2026-13-01") === null);

  section("FSSAI: one listing per quarterly intake");
  check(
    "the intake id names the quarter",
    intakeId("Jan", "2027") === "intake-2027-jan",
  );
  /*
   * The duplicate-prevention story. Every quarter applies through the
   * same URL, so the id — not the URL — is what separates intakes.
   */
  check(
    "a different quarter is a different id",
    intakeId("Apr", "2027") !== intakeId("Jan", "2027"),
  );
  check(
    "and the same quarter is always the same id, so a re-run updates",
    intakeId("jan", "2027") === intakeId("Jan", "2027"),
  );

  const http = jsonClient(fssaiMeta());
  const { jobs, warnings } = await fssaiConnector.fetchJobs({
    board: { boardIdentifier: "internship" },
    http,
    logger: silent,
    limit: 50,
  });

  check("exactly one listing is published", jobs.length === 1, `${jobs.length}`);
  const job = jobs[0]!;
  check("no warnings on a healthy, pinned intake", warnings.length === 0, warnings.join("; "));

  section("FSSAI: the listing's own fields");
  check(
    "the official application URL is preserved exactly",
    job.applicationUrl === "https://sites.fssai.gov.in/internship/apply",
    job.applicationUrl,
  );
  check(
    "the title names the quarter, so the next intake is visibly distinct",
    job.title === "FSSAI Internship — January–March 2027 intake",
    job.title,
  );
  check("the employer is FSSAI itself", job.companyName.includes("FSSAI"));
  check(
    "it is an India opportunity",
    job.country === "India" && job.location === "India",
  );
  check("it is typed as an internship", job.employmentType === "Internship");
  check(
    "the deadline is the stated closing date",
    job.deadline === "2026-12-23T18:29:59.000Z",
    String(job.deadline),
  );
  check(
    "the opening date is carried as the posting date",
    job.postedAt?.startsWith("2026-12-13T18:30") === true,
  );

  const text = job.descriptionText ?? "";

  section("FSSAI: HQ, regional offices and the laboratories stay apart");
  check("headquarters is named as such", text.includes("Headquarters — HQ New Delhi"));
  check(
    "regional offices are their own tier",
    text.includes("Regional offices — NRO Ghaziabad"),
  );
  check(
    "the National Food Laboratories are their own tier",
    text.includes("National Food Laboratories — NFL Ghaziabad"),
  );
  check(
    "a location FSSAI has switched off is not advertised",
    !text.includes("Guwahati"),
  );

  section("FSSAI: not every discipline at every location");
  check(
    "departments are listed against the office that offers them",
    text.includes("HQ New Delhi: Science & Standards, IT") &&
      text.includes("NRO Ghaziabad: Food Imports Clearance and Licensing"),
  );
  check(
    "a department FSSAI has switched off is not offered",
    !text.includes("FSMS"),
  );
  check(
    "and the caveat is stated outright",
    text.includes("Not every discipline is offered at every location"),
  );
  check(
    "the HQ-only disciplines are named",
    text.includes("Offered at headquarters only") &&
      text.includes("Bachelor/Master of Law"),
  );

  section("FSSAI: eligibility as published");
  check(
    "the third- and fourth-year B.Tech rule is stated",
    text.includes("3rd and 4th year students only") &&
      text.includes("not 1st or 2nd year"),
  );
  check(
    "the CS/IT streams are named",
    text.includes("Computer Science") && text.includes("Software Engineering"),
  );
  check(
    "the placeholder criterion is not published as an eligibility rule",
    !text.includes("Any Other"),
  );

  section("FSSAI: nothing invented");
  /*
   * Rs 10,000 is for the whole internship and is conditional. A reader
   * who takes it as monthly over a six-month placement is out sixfold.
   */
  check(
    "the stipend is stated for the whole period, not per month",
    text.includes("Rs. 10,000 for the whole internship period"),
  );
  check(
    "and as conditional rather than guaranteed",
    text.includes("assessed as deserving"),
  );
  check(
    "no selection or joining date is invented",
    text.includes("'will be communicated'") &&
      !/shortlist[^.]*\d{4}-\d{2}-\d{2}/i.test(text),
  );
  check(
    "department allocation is not promised",
    text.includes("not a confirmation of allocation"),
  );
  check(
    "the tenure is given as the circular states it",
    text.includes("Minimum 2 months") && text.includes("maximum of 6 months"),
  );
  check(
    "FSSAI is credited and the circular cited",
    text.includes("Source: FSSAI Internship Portal") &&
      text.includes("HR-33012/4/2026-HR-FSSAI"),
  );

  section("FSSAI: when the circular is reissued");
  {
    /*
     * The pin. Facts read from a scanned circular cannot be re-read each
     * run, so if FSSAI reissues it the connector must stop asserting them
     * rather than publish last quarter's terms as current.
     */
    const { jobs: j2, warnings: w2 } = await fssaiConnector.fetchJobs({
      board: { boardIdentifier: "internship" },
      http: jsonClient(fssaiMeta({ advertisementVersion: "something-new" })),
      logger: silent,
      limit: 50,
    });
    const t2 = j2[0]?.descriptionText ?? "";
    check(
      "a reissued advertisement is reported",
      w2.some((w) => w.includes("reissued")),
      w2.join("; "),
    );
    check(
      "the stale stipend is withheld rather than restated",
      !t2.includes("Rs. 10,000"),
    );
    check("so is the stale tenure", !t2.includes("Minimum 2 months"));
    check(
      "and the reader is told why",
      t2.includes("reissued the advertisement"),
    );
    check(
      "but the live facts are still published",
      t2.includes("HQ New Delhi") && j2[0]?.deadline === "2026-12-23T18:29:59.000Z",
    );
  }

  section("FSSAI: closure and lifecycle");
  {
    /*
     * A closed intake is an empty success, not a failure — that is what
     * lets the lifecycle pass close the listing instead of leaving a dead
     * application window on the site.
     */
    const { jobs: j3, warnings: w3 } = await fssaiConnector.fetchJobs({
      board: { boardIdentifier: "internship" },
      http: jsonClient(fssaiMeta({ open: false, intakeState: "closed" })),
      logger: silent,
      limit: 50,
    });
    check("a closed intake publishes nothing", j3.length === 0);
    check(
      "and says so, rather than failing",
      w3.some((w) => w.includes("not open")),
      w3.join("; "),
    );
  }
  {
    const { jobs: j4 } = await fssaiConnector.fetchJobs({
      board: { boardIdentifier: "internship" },
      http: jsonClient(fssaiMeta({ open: false, intakeState: "upcoming" })),
      logger: silent,
      limit: 50,
    });
    check("an intake that has not opened yet publishes nothing", j4.length === 0);
  }
  {
    const next = toJob(
      fssaiMeta({ month: "Apr", year: "2027", closingDate: "2027-03-20" }) as never,
    );
    check(
      "the following quarter becomes its own listing",
      next?.externalId === "intake-2027-apr",
      next?.externalId,
    );
    check(
      "with its own title",
      next?.title === "FSSAI Internship — April–June 2027 intake",
      next?.title,
    );
  }

  section("FSSAI: malformed and empty responses");
  for (const [label, payload] of [
    ["an empty object", {}],
    ["an array", []],
    ["no intake named", fssaiMeta({ month: undefined, year: undefined })],
  ] as [string, unknown][]) {
    let threw = false;
    try {
      await fssaiConnector.fetchJobs({
        board: { boardIdentifier: "internship" },
        http: jsonClient(payload),
        logger: silent,
        limit: 50,
      });
    } catch {
      threw = true;
    }
    check(`${label} throws rather than silently publishing nothing`, threw);
  }
  {
    let threw = false;
    try {
      await fssaiConnector.fetchJobs({
        board: { boardIdentifier: "internship" },
        http: jsonClient(fssaiMeta({ closingDate: undefined })),
        logger: silent,
        limit: 50,
      });
    } catch {
      threw = true;
    }
    check("an open intake with no closing date throws", threw);
  }

  check(
    "the one real board is accepted",
    fssaiConnector.validateBoard("internship").ok,
  );
  check(
    "an office name is not a board",
    !fssaiConnector.validateBoard("hq-new-delhi").ok,
  );
}

async function main() {
  console.log("Source coverage, credentials and connectors");
  statusModel();
  statusResolution();
  await credentials();
  await kaggle();
  await nsp();
  await remoteOk();
  await hackClub();
  await fssai();
  await selfIdentifyingDedupe();
  await boardProbe();
  await discoveryPromotion();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void (main as () => Promise<void>)();
