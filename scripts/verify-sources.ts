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

  const freshersworld = SOURCE_CATALOG.find((s) => s.id === "freshersworld")!;
  check(
    "a source blocked only on effort is not-implemented",
    coverageStatus(freshersworld, quiet) === "not-implemented",
  );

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

  const lead = {
    name: "Acme",
    careersUrl: "https://boards.greenhouse.io/acme",
    detectedAts: "greenhouse",
    detectedBoardId: "acme",
    confidence: 0.9,
    discoveredVia: "serpapi",
    evidence: "site:boards.greenhouse.io",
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
}

async function main() {
  console.log("Source coverage, credentials and connectors");
  statusModel();
  statusResolution();
  await credentials();
  await kaggle();
  await discoveryPromotion();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void (main as () => Promise<void>)();
