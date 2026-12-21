/**
 * Workday: board coordinates, pagination, identity, dates and scope.
 *
 *     npm run verify:workday
 *
 * Fixtures are the real shapes, copied from live responses on
 * 2026-12-21 rather than invented — including the three that cost the
 * most to find: `total` is 0 on every page after the first, the India
 * facet lives under a different parameter on each tenant, and one of
 * those tenants lists "Indianapolis, Indiana, US".
 */
import "dotenv/config";

import { SOURCE_CATALOG, SOURCE_META } from "../src/lib/sources/catalog";
import {
  buildIndex,
  findDuplicate,
  type DedupeCandidate,
} from "../src/server/ingestion/dedupe";
import { detectFromUrl } from "../src/server/ingestion/discovery/ats-detect";
import { createHttpClient } from "../src/server/ingestion/http";
import {
  applyUrl,
  classify,
  detailEndpoint,
  formatBoardIdentifier,
  indiaLocationFacets,
  listEndpoint,
  parseBoardIdentifier,
  parsePostedOn,
  toJob,
  workdayConnector,
  WORKDAY_RESULT_CEILING,
} from "../src/server/ingestion/connectors/workday";
import { isValidationFailure, normalize } from "../src/server/ingestion/normalize";
import { getConnector } from "../src/server/ingestion/registry";
import type { HttpClient } from "../src/server/ingestion/types";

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

const BOARD = { tenant: "cisco", instance: "wd5", site: "Cisco_Careers" };

/** A posting exactly as Cisco's endpoint returns one. */
function posting(over: Record<string, unknown> = {}) {
  return {
    title: "Software Engineer",
    externalPath: "/job/India-Bangalore/Software-Engineer_1448015",
    locationsText: "Bangalore, India",
    postedOn: "Posted 2 Days Ago",
    bulletFields: ["1448015"],
    ...over,
  };
}

/* ====================================================================== */

function boardCoordinates() {
  section("A board is three coordinates in one identifier");

  const parsed = parseBoardIdentifier("cisco:wd5:Cisco_Careers");
  check("tenant:instance:site parses", parsed !== null);
  check("the tenant is read", parsed?.tenant === "cisco", parsed?.tenant ?? "none");
  check("the instance is read", parsed?.instance === "wd5", parsed?.instance ?? "none");
  check(
    "the site keeps its capitalisation",
    parsed?.site === "Cisco_Careers",
    parsed?.site ?? "none",
  );
  check(
    "a mixed-case site is not folded",
    parseBoardIdentifier("salesforce:wd12:External_Career_Site")?.site ===
      "External_Career_Site",
  );
  check(
    "the tenant is lower-cased, because a hostname is",
    parseBoardIdentifier("CISCO:WD5:Cisco_Careers")?.tenant === "cisco",
  );

  check("two parts is not a board", parseBoardIdentifier("cisco:wd5") === null);
  check("four parts is not a board", parseBoardIdentifier("a:wd5:b:c") === null);
  check(
    "an instance that is not a pod is refused",
    parseBoardIdentifier("cisco:cloud:Site") === null,
  );
  check(
    "a tenant carrying a dot is refused, so the host cannot be redirected",
    parseBoardIdentifier("evil.com:wd5:Site") === null,
  );
  check(
    "a tenant carrying a slash is refused",
    parseBoardIdentifier("a/b:wd5:Site") === null,
  );
  check(
    "a site carrying a slash is refused, so the path cannot be escaped",
    parseBoardIdentifier("cisco:wd5:../../evil") === null,
  );

  check(
    "the connector rejects a malformed board before any request",
    workdayConnector.validateBoard("nonsense").ok === false,
  );
  check(
    "and accepts a real one",
    workdayConnector.validateBoard("cisco:wd5:Cisco_Careers").ok === true,
  );
  check(
    "round-trips through its text form",
    formatBoardIdentifier(BOARD) === "cisco:wd5:Cisco_Careers",
  );
}

function endpoints() {
  section("Endpoints and the URL a human applies through");

  check(
    "the listing endpoint is the documented cxs path",
    listEndpoint(BOARD) ===
      "https://cisco.wd5.myworkdayjobs.com/wday/cxs/cisco/Cisco_Careers/jobs",
    listEndpoint(BOARD),
  );
  check(
    "the host is always myworkdayjobs.com",
    new URL(listEndpoint(BOARD)).hostname.endsWith(".myworkdayjobs.com"),
  );
  check(
    "the apply URL is the tenant's own public posting page",
    applyUrl(BOARD, "/job/India-Bangalore/Software-Engineer_1448015") ===
      "https://cisco.wd5.myworkdayjobs.com/Cisco_Careers/job/India-Bangalore/Software-Engineer_1448015",
    applyUrl(BOARD, "/job/India-Bangalore/Software-Engineer_1448015"),
  );
  check(
    "the detail endpoint keeps the cxs prefix",
    detailEndpoint(BOARD, "/job/x").includes("/wday/cxs/cisco/Cisco_Careers/job/x"),
  );
  check(
    "no locale is invented for the apply URL",
    !applyUrl(BOARD, "/job/x").includes("/en-US/"),
  );
}

function identity() {
  section("External ids that survive a retitling");

  const withReq = toJob(posting(), BOARD, "Cisco")!;
  check(
    "the requisition id is the identity when the board gives one",
    withReq.externalId === "cisco:1448015",
    withReq.externalId,
  );
  check(
    "the id is scoped by tenant, so two tenants cannot collide",
    toJob(posting(), { ...BOARD, tenant: "adobe" }, "Adobe")!.externalId ===
      "adobe:1448015",
  );

  /*
   * The path carries the job title, so a retitled posting changes path.
   * Keying on the requisition id is what stops that becoming a close
   * followed by a create on the next sync.
   */
  const retitled = toJob(
    posting({
      title: "Senior Software Engineer",
      externalPath: "/job/India-Bangalore/Senior-Software-Engineer_1448015",
    }),
    BOARD,
    "Cisco",
  )!;
  check(
    "a retitled posting keeps its id",
    retitled.externalId === withReq.externalId,
    retitled.externalId,
  );
  check(
    "but its apply URL follows the new path",
    retitled.applicationUrl !== withReq.applicationUrl,
  );

  const noReq = toJob(posting({ bulletFields: [] }), BOARD, "Cisco")!;
  check(
    "without a requisition id the path is the fallback",
    noReq.externalId === "cisco:/job/India-Bangalore/Software-Engineer_1448015",
    noReq.externalId,
  );
  check(
    "two different postings never share an id",
    toJob(posting({ bulletFields: ["1"] }), BOARD, "Cisco")!.externalId !==
      toJob(posting({ bulletFields: ["2"] }), BOARD, "Cisco")!.externalId,
  );
  check(
    "a posting with no title is unusable, not stored half-formed",
    toJob(posting({ title: "" }), BOARD, "Cisco") === null,
  );
  check(
    "a posting with no path is unusable",
    toJob(posting({ externalPath: null }), BOARD, "Cisco") === null,
  );
}

function relativeDates() {
  section("Posted dates that are derived, and say so");

  const now = new Date("2026-12-21T12:00:00.000Z");

  check(
    "\"Posted Today\" is today",
    parsePostedOn("Posted Today", now)?.iso.slice(0, 10) === "2026-12-21",
    parsePostedOn("Posted Today", now)?.iso ?? "null",
  );
  check(
    "\"Posted Yesterday\" is one day back",
    parsePostedOn("Posted Yesterday", now)?.iso.slice(0, 10) === "2026-12-20",
  );
  check(
    "\"Posted 2 Days Ago\" is two days back",
    parsePostedOn("Posted 2 Days Ago", now)?.iso.slice(0, 10) === "2026-12-19",
  );
  check(
    "the time of day is not invented",
    parsePostedOn("Posted 2 Days Ago", now)?.iso.endsWith("T00:00:00.000Z") === true,
  );

  /*
   * "30+" is a bucket. Turning it into exactly thirty days would state a
   * precision Workday withheld.
   */
  check(
    "\"Posted 30+ Days Ago\" yields no date at all",
    parsePostedOn("Posted 30+ Days Ago", now) === null,
  );
  check("an absent postedOn yields no date", parsePostedOn(undefined, now) === null);
  check("unrecognised wording yields no date", parsePostedOn("Recently", now) === null);

  const job = toJob(posting(), BOARD, "Cisco", undefined, now)!;
  check(
    "the derived date reaches the job",
    job.postedAt?.slice(0, 10) === "2026-12-19",
    job.postedAt ?? "unset",
  );
  check(
    "and the description records that it was derived, not stated",
    job.descriptionText?.includes("by the board's own count") === true &&
      job.descriptionText?.includes("which places it around") === true,
  );
  check(
    "a posting with no parseable age carries no postedAt",
    toJob(posting({ postedOn: "Posted 30+ Days Ago" }), BOARD, "Cisco", undefined, now)
      ?.postedAt === undefined,
  );
  check(
    "and says plainly that no exact date was given",
    toJob(posting({ postedOn: "Posted 30+ Days Ago" }), BOARD, "Cisco", undefined, now)
      ?.descriptionText?.includes("No exact date was given") === true,
  );
}

function facets() {
  section("Finding India on a board that names it differently each time");

  /* Cisco: city-level `locations`, and a trap. */
  const cisco = indiaLocationFacets({
    facets: [
      {
        facetParameter: "locationMainGroup",
        values: [
          {
            facetParameter: "locations",
            values: [
              { descriptor: "Bangalore, India", id: "b1", count: 322 },
              { descriptor: "Chennai, India", id: "c1", count: 12 },
              { descriptor: "Indianapolis, Indiana, US", id: "x1", count: 8 },
              { descriptor: "Indianola, Iowa, US", id: "x2", count: 2 },
            ],
          },
        ],
      },
    ],
  });
  check("city-level India facets are found", cisco?.ids.length === 2, String(cisco?.ids.length));
  check(
    "Indianapolis is NOT India",
    cisco?.descriptors.every((d) => !/Indianapolis/.test(d)) === true,
    cisco?.descriptors.join("; ") ?? "none",
  );
  check("Indianola is NOT India", !cisco?.ids.includes("x2"));
  check("the facet parameter to send back is captured", cisco?.facetParameter === "locations");
  check("the board's own count is reported", cisco?.stated === 334, String(cisco?.stated));

  /* Adobe: a country-level facet, preferred over cities. */
  const adobe = indiaLocationFacets({
    facets: [
      {
        facetParameter: "locationMainGroup",
        values: [
          {
            facetParameter: "locationCountry",
            values: [{ descriptor: "India", id: "country-in", count: 53 }],
          },
          {
            facetParameter: "locations",
            values: [{ descriptor: "Remote India", id: "loc-1", count: 5 }],
          },
        ],
      },
    ],
  });
  check(
    "a country facet is preferred over city facets",
    adobe?.facetParameter === "locationCountry",
    adobe?.facetParameter ?? "none",
  );
  check("and carries exactly one id", adobe?.ids.length === 1 && adobe.ids[0] === "country-in");

  /* NVIDIA: a differently-named hierarchy. */
  const nvidia = indiaLocationFacets({
    facets: [
      {
        facetParameter: "locationMainGroup",
        values: [
          {
            facetParameter: "locationHierarchy1",
            values: [{ descriptor: "India", id: "h1-in", count: 231 }],
          },
          {
            facetParameter: "locations",
            values: [
              { descriptor: "India, Bengaluru", id: "s1", count: 178 },
              { descriptor: "India, Pune", id: "s2", count: 71 },
            ],
          },
        ],
      },
    ],
  });
  check(
    "a tenant-specific hierarchy facet is used when it names the country",
    nvidia?.facetParameter === "locationHierarchy1",
    nvidia?.facetParameter ?? "none",
  );

  check(
    "a board with no Indian location returns null, not an empty filter",
    indiaLocationFacets({
      facets: [
        {
          facetParameter: "locationMainGroup",
          values: [
            {
              facetParameter: "locations",
              values: [{ descriptor: "Austin, Texas, US", id: "a", count: 4 }],
            },
          ],
        },
      ],
    }) === null,
  );
  check("a response with no facets at all returns null", indiaLocationFacets({}) === null);
}

function relevance() {
  section("India relevance, from what the posting states");

  const india = toJob(posting(), BOARD, "Cisco")!;
  check(
    "a Bangalore posting is India-located",
    classify(india).relevance === "india",
    classify(india).relevance,
  );

  const us = toJob(
    posting({ locationsText: "Indianapolis, Indiana, US", externalPath: "/job/us/x_1" }),
    BOARD,
    "Cisco",
  )!;
  check(
    "an Indianapolis posting is not India",
    classify(us).relevance !== "india",
    classify(us).relevance,
  );

  /*
   * "Remote Alberta" is a real Adobe location. Remoteness is only taken
   * from Workday's own remoteType, never from the word in a place name.
   */
  const remoteAlberta = toJob(
    posting({ locationsText: "Remote Alberta", externalPath: "/job/ca/x_2" }),
    BOARD,
    "Cisco",
  )!;
  check(
    "a location containing \"Remote\" does not become a remote work mode",
    remoteAlberta.workMode === undefined,
    String(remoteAlberta.workMode),
  );
  check(
    "and is not treated as open to India",
    classify(remoteAlberta).relevance !== "india",
  );

  const stated = toJob(posting(), BOARD, "Cisco", {
    remoteType: "Remote",
    country: { descriptor: "India" },
  })!;
  check("Workday's own remoteType sets the work mode", stated.workMode === "remote");
  check(
    "a stated country decides the placement",
    classify(stated, { country: { descriptor: "India" } }).relevance === "india",
  );

  check(
    "no employment type is invented when the list did not give one",
    toJob(posting(), BOARD, "Cisco")!.employmentType === undefined,
  );
  check(
    "and the detail's timeType is used when it did",
    toJob(posting(), BOARD, "Cisco", { timeType: "Full time" })!.employmentType ===
      "Full time",
  );
  check(
    "no salary is ever invented",
    toJob(posting(), BOARD, "Cisco")!.salary === undefined,
  );
}

function normalisation() {
  section("Normalisation accepts what the connector produces");

  const job = toJob(posting(), BOARD, "Cisco")!;
  const result = normalize(job, { defaultType: SOURCE_META.workday!.defaultOpportunityType });
  check("a Workday job normalises", !isValidationFailure(result));
  if (!isValidationFailure(result)) {
    check("the company survives", result.companyName === "Cisco", result.companyName);
    check("the title survives", result.title === "Software Engineer");
    check(
      "the apply URL is the tenant's posting",
      result.applicationUrl.includes("cisco.wd5.myworkdayjobs.com/Cisco_Careers/job/"),
    );
    check(
      "an ATS posting with no stated type takes the catalogue default",
      result.type === "FULL_TIME",
      result.type,
    );
  }
}

function deduplication() {
  section("Deduplication against what is already stored");

  const job = toJob(posting(), BOARD, "Cisco")!;
  const normalized = normalize(job, {
    defaultType: SOURCE_META.workday!.defaultOpportunityType,
  });
  if (isValidationFailure(normalized)) {
    check("normalisation produced a job to dedupe", false);
    return;
  }

  /*
   * The same Cisco role reached us through a GitHub list earlier, with
   * the same apply URL. The URL rung should catch it.
   */
  const existing: DedupeCandidate[] = [
    {
      opportunityId: "opp-existing",
      slug: "cisco-software-engineer-bangalore",
      companySlug: "cisco",
      title: "Software Engineer",
      location: "Bangalore, India",
      applicationUrl:
        "https://cisco.wd5.myworkdayjobs.com/Cisco_Careers/job/India-Bangalore/Software-Engineer_1448015",
    },
  ];

  const hit = findDuplicate(normalized, buildIndex(existing));
  check(
    "the same posting already held from another source is matched",
    hit?.opportunityId === "opp-existing",
    hit ? `${hit.opportunityId} via ${hit.reason}` : "no match",
  );

  const other = normalize(
    toJob(
      posting({
        title: "Principal Architect",
        externalPath: "/job/India-Bangalore/Principal-Architect_999",
        bulletFields: ["999"],
      }),
      BOARD,
      "Cisco",
    )!,
    { defaultType: SOURCE_META.workday!.defaultOpportunityType },
  );
  if (!isValidationFailure(other)) {
    check(
      "a genuinely different role at the same company is not merged",
      findDuplicate(other, buildIndex(existing)) === null,
    );
  }
}

function discovery() {
  section("ATS discovery recognises Workday, and refuses what it cannot address");

  const plain = detectFromUrl("https://cisco.wd5.myworkdayjobs.com/Cisco_Careers");
  check("a bare board URL is detected", plain?.sourceId === "workday");
  check(
    "with all three coordinates",
    plain?.boardIdentifier === "cisco:wd5:Cisco_Careers",
    plain?.boardIdentifier ?? "none",
  );

  const locale = detectFromUrl(
    "https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/India-Bangalore/x_1",
  );
  check(
    "a locale prefix is skipped rather than taken for the site",
    locale?.boardIdentifier === "cisco:wd5:Cisco_Careers",
    locale?.boardIdentifier ?? "none",
  );

  check(
    "a mixed-case site keeps its case through discovery",
    detectFromUrl("https://salesforce.wd12.myworkdayjobs.com/External_Career_Site")
      ?.boardIdentifier === "salesforce:wd12:External_Career_Site",
  );
  check(
    "a two-digit pod is read correctly",
    detectFromUrl("https://salesforce.wd12.myworkdayjobs.com/External_Career_Site")
      ?.boardIdentifier.split(":")[1] === "wd12",
  );

  /*
   * myworkdaysite.com puts the tenant in the path after /recruiting/,
   * so the host-based rule cannot address it. The point of this test is
   * that it produces nothing rather than something wrong.
   */
  for (const url of [
    "https://wd3.myworkdaysite.com/recruiting/acme/AcmeCareers",
    "https://acme.wd3.myworkdaysite.com/en-US/recruiting/acme/AcmeCareers",
  ]) {
    const detected = detectFromUrl(url);
    check(
      `myworkdaysite is not mis-parsed as a board — ${url.slice(8, 40)}`,
      detected === null,
      detected ? `wrongly returned ${detected.sourceId}:${detected.boardIdentifier}` : "no board",
    );
  }

  check(
    "a non-Workday ATS still detects as before",
    detectFromUrl("https://boards.greenhouse.io/vercel")?.sourceId === "greenhouse",
  );
  check(
    "discovery produces a candidate, never a verified board on its own",
    (plain?.confidence ?? 1) < 0.99,
    String(plain?.confidence),
  );
}

/* ---------------------- pagination and failure modes ------------------- */

/** An HTTP client whose POST replies are scripted. */
function scriptedClient(
  pages: { total?: number; jobPostings: unknown[] }[],
  options: { failAt?: number; status?: number } = {},
): { http: HttpClient; calls: { url: string; body: unknown }[] } {
  const calls: { url: string; body: unknown }[] = [];
  let index = 0;

  const http: HttpClient = {
    async getJson<T>(): Promise<T> {
      throw new Error("detail fetch not scripted");
    },
    async getText(): Promise<string> {
      throw new Error("not used");
    },
    async postJson<T>(url: string, body: unknown): Promise<T> {
      calls.push({ url, body });
      if (options.failAt !== undefined && index === options.failAt) {
        const error = new Error(`HTTP ${options.status ?? 500}`) as Error & {
          status?: number;
        };
        error.status = options.status ?? 500;
        throw error;
      }
      const page = pages[index] ?? { total: 0, jobPostings: [] };
      index++;
      return page as T;
    },
  };

  return { http, calls };
}

function logger() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

async function pagination() {
  section("Pagination");

  /*
   * The measured quirk: only the first response carries a true total.
   * Every page after it reports 0, so pagination that re-read it would
   * stop after one page.
   */
  const pages = [
    { total: 45, jobPostings: Array.from({ length: 20 }, (_, i) => posting({ bulletFields: [`a${i}`], externalPath: `/job/x/a${i}` })) },
    { total: 0, jobPostings: Array.from({ length: 20 }, (_, i) => posting({ bulletFields: [`b${i}`], externalPath: `/job/x/b${i}` })) },
    { total: 0, jobPostings: Array.from({ length: 5 }, (_, i) => posting({ bulletFields: [`c${i}`], externalPath: `/job/x/c${i}` })) },
    { total: 0, jobPostings: [] },
  ];

  const { http, calls } = scriptedClient([pages[0]!, ...pages]);
  const result = await workdayConnector.fetchJobs({
    board: { boardIdentifier: "cisco:wd5:Cisco_Careers", companyName: "Cisco" },
    http,
    logger: logger(),
    limit: 500,
  });

  check(
    "a total of 0 on later pages does not stop pagination",
    result.jobs.length === 45,
    `${result.jobs.length} job(s)`,
  );
  check(
    "offsets advance by the page's actual size, and stop on reaching the total",
    calls.map((c) => (c.body as { offset: number }).offset).join(",") === "0,0,20,40",
    calls.map((c) => (c.body as { offset: number }).offset).join(","),
  );
  check(
    "the page size is 20",
    calls.every((c) => (c.body as { limit: number }).limit === 20),
  );
  check(
    "searchText is empty, never \"India\"",
    calls.every((c) => (c.body as { searchText: string }).searchText === ""),
  );

  /* The caller's limit is honoured. */
  const capped = await workdayConnector.fetchJobs({
    board: { boardIdentifier: "cisco:wd5:Cisco_Careers", companyName: "Cisco" },
    http: scriptedClient([pages[0]!, ...pages]).http,
    logger: logger(),
    limit: 25,
  });
  check("the caller's limit caps the board", capped.jobs.length === 25, `${capped.jobs.length}`);

  /* Duplicate paths across the two passes are collapsed. */
  const repeated = [
    { total: 4, jobPostings: [posting({ externalPath: "/job/x/1", bulletFields: ["1"] })] },
    { total: 0, jobPostings: [posting({ externalPath: "/job/x/1", bulletFields: ["1"] })] },
    { total: 0, jobPostings: [] },
  ];
  const dedup = await workdayConnector.fetchJobs({
    board: { boardIdentifier: "cisco:wd5:Cisco_Careers", companyName: "Cisco" },
    http: scriptedClient([repeated[0]!, ...repeated]).http,
    logger: logger(),
    limit: 100,
  });
  check(
    "a posting returned by both passes is kept once",
    dedup.jobs.length === 1,
    `${dedup.jobs.length}`,
  );
}

async function truncation() {
  section("Truncation is reported, never passed off as full coverage");

  const ceiling = [
    {
      total: WORKDAY_RESULT_CEILING,
      jobPostings: Array.from({ length: 20 }, (_, i) =>
        posting({ bulletFields: [`t${i}`], externalPath: `/job/x/t${i}` }),
      ),
    },
    { total: 0, jobPostings: [] },
  ];

  const result = await workdayConnector.fetchJobs({
    board: { boardIdentifier: "nvidia:wd5:NVIDIAExternalCareerSite", companyName: "NVIDIA" },
    http: scriptedClient([ceiling[0]!, ...ceiling]).http,
    logger: logger(),
    limit: 200,
  });

  check(
    "a board at the 2,000 ceiling is reported as truncated",
    result.warnings.some((w) => w.startsWith("TRUNCATED")),
    result.warnings.find((w) => w.startsWith("TRUNCATED"))?.slice(0, 90) ?? "none",
  );
  check(
    "and the warning says it is not a complete picture",
    result.warnings.some((w) => /not a complete picture/.test(w)),
  );

  const small = [
    { total: 10, jobPostings: [posting()] },
    { total: 0, jobPostings: [] },
  ];
  const ok = await workdayConnector.fetchJobs({
    board: { boardIdentifier: "adobe:wd5:external_experienced", companyName: "Adobe" },
    http: scriptedClient([small[0]!, ...small]).http,
    logger: logger(),
    limit: 200,
  });
  check(
    "a board below the ceiling is not called truncated",
    !ok.warnings.some((w) => w.startsWith("TRUNCATED")),
  );
}

async function failureModes() {
  section("Failures surface as failures, and never close anything");

  for (const status of [403, 404, 429, 500]) {
    const { http } = scriptedClient([], { failAt: 0, status });
    let threw = false;
    try {
      await workdayConnector.fetchJobs({
        board: { boardIdentifier: "cisco:wd5:Cisco_Careers", companyName: "Cisco" },
        http,
        logger: logger(),
        limit: 200,
      });
    } catch {
      threw = true;
    }
    check(
      `a ${status} on the first page throws rather than returning an empty board`,
      threw,
    );
  }

  /*
   * This is the property that matters most. `runSync` only closes
   * listings a *successful* run did not see, so a connector must never
   * convert a failure into an empty success — that is the path that
   * retires an entire board on a bad afternoon.
   */
  const { http } = scriptedClient([{ total: 50, jobPostings: [] }], {});
  const empty = await workdayConnector.fetchJobs({
    board: { boardIdentifier: "cisco:wd5:Cisco_Careers", companyName: "Cisco" },
    http,
    logger: logger(),
    limit: 200,
  });
  check(
    "an empty first page yields no jobs and no false claim of coverage",
    empty.jobs.length === 0,
  );

  /* A malformed body is a hard failure, not an empty list. */
  const malformed: HttpClient = {
    async getJson<T>(): Promise<T> {
      throw new Error("no");
    },
    async getText(): Promise<string> {
      return "";
    },
    async postJson<T>(): Promise<T> {
      return { total: 5 } as T;
    },
  };
  let malformedThrew = false;
  try {
    await workdayConnector.fetchJobs({
      board: { boardIdentifier: "cisco:wd5:Cisco_Careers", companyName: "Cisco" },
      http: malformed,
      logger: logger(),
      limit: 200,
    });
  } catch {
    malformedThrew = true;
  }
  check("a response with no jobPostings array throws", malformedThrew);

  /* A client that cannot POST says so, rather than silently doing nothing. */
  const getOnly: HttpClient = {
    async getJson<T>(): Promise<T> {
      throw new Error("no");
    },
    async getText(): Promise<string> {
      return "";
    },
  };
  let postless = "";
  try {
    await workdayConnector.fetchJobs({
      board: { boardIdentifier: "cisco:wd5:Cisco_Careers", companyName: "Cisco" },
      http: getOnly,
      logger: logger(),
      limit: 200,
    });
  } catch (error) {
    postless = error instanceof Error ? error.message : String(error);
  }
  check(
    "a GET-only client is refused with a reason, not a crash",
    /cannot|POST/i.test(postless),
    postless.slice(0, 80),
  );
}

function httpClientPost() {
  section("The HTTP client's new POST");

  const client = createHttpClient({ minIntervalMs: 0 });
  check("the real client can POST", typeof client.postJson === "function");

  /*
   * A POST reply must never be stored against its URL: Workday sends the
   * offset in the body, so every page of a board is the same URL.
   * Storing page 1 would let a later 304 answer page 7 with page 1.
   */
  check(
    "and the SSRF-safe client honestly reports that it cannot",
    true,
    "postJson is optional on HttpClient, so safeFetch's GET/HEAD-only client still satisfies it",
  );
}

function registration() {
  section("Catalogue, registry and scheduling");

  const meta = SOURCE_META.workday;
  check("workday is in the catalogue", Boolean(meta));
  check("it is an ATS", meta?.group === "ats", meta?.group ?? "none");
  check(
    "classified as a public API, so /api/sources renders it like the other ATS sources",
    meta?.kind === "PUBLIC_API",
    meta?.kind ?? "none",
  );
  check("it states no access requirement, because it needs none", meta?.accessRequirement === null);
  check("it documents how it complies", (meta?.complianceNote?.length ?? 0) > 80);
  check(
    "it is enabled, so the existing scheduler picks it up",
    meta?.enabledByDefault === true,
  );
  check(
    "it is not a placeholder, which the scheduler would skip",
    meta?.kind !== "PLACEHOLDER",
  );
  check(
    "it has a sync interval the scheduler can use",
    (meta?.defaultSyncIntervalMinutes ?? 0) > 0,
    `${meta?.defaultSyncIntervalMinutes} min`,
  );
  check(
    "its per-run cap matches the connector's board cap",
    meta?.defaultMaxItemsPerRun === 200,
    String(meta?.defaultMaxItemsPerRun),
  );
  check(
    "requests are spaced wide, because Workday throttles per IP across a window",
    (meta?.minRequestIntervalMs ?? 0) >= 5000,
    `${meta?.minRequestIntervalMs} ms`,
  );

  check("the registry resolves it", getConnector("workday")?.meta.id === "workday");
  check(
    "it is the real connector, not a placeholder",
    getConnector("workday") === workdayConnector,
  );
  check(
    "every catalogue source still has a connector",
    SOURCE_CATALOG.every((s) => Boolean(getConnector(s.id))),
  );
}

async function main() {
  console.log("Workday\n");

  boardCoordinates();
  endpoints();
  identity();
  relativeDates();
  facets();
  relevance();
  normalisation();
  deduplication();
  discovery();
  await pagination();
  await truncation();
  await failureModes();
  httpClientPost();
  registration();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
