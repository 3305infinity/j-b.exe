/**
 * Test suite for the ingestion engine.
 *
 * Runs entirely offline against a stubbed fetch and the in-memory store, so
 * it exercises the real pipeline — connectors, normalisation, validation,
 * dedup, lifecycle, retries and health — without a database, Redis, or the
 * network. Run with `npm run verify:ingestion`.
 */
import { ashbyConnector } from "../src/server/ingestion/connectors/ashby";
import { greenhouseConnector } from "../src/server/ingestion/connectors/greenhouse";
import { leverConnector } from "../src/server/ingestion/connectors/lever";
import { recruiteeConnector } from "../src/server/ingestion/connectors/recruitee";
import { workableConnector } from "../src/server/ingestion/connectors/workable";
import {
  buildIndex,
  findDuplicate,
  normalizeUrl,
  titleKey,
} from "../src/server/ingestion/dedupe";
import {
  detectFromHtml,
  detectFromUrl,
} from "../src/server/ingestion/discovery/ats-detect";
import { parseEvents } from "../src/server/ingestion/connectors/mlh";
import { slugFromWebsite } from "../src/server/ingestion/discovery/wikidata";
import { createHttpClient } from "../src/server/ingestion/http";
import {
  classifyMode,
  classifyType,
  normalize,
  normalizeBatch,
  validate,
  isValidationFailure,
  type NormalizedJob,
} from "../src/server/ingestion/normalize";
import { deriveHealth, runSync } from "../src/server/ingestion/pipeline";
import { CONNECTORS, getConnector } from "../src/server/ingestion/registry";
import { MemoryIngestionStore } from "../src/server/ingestion/store/memory-store";
import type { RawJob } from "../src/server/ingestion/types";
import { SOURCE_CATALOG } from "../src/lib/sources/catalog";

let failures = 0;
let checks = 0;

function check(name: string, condition: boolean, detail = "") {
  checks++;
  if (condition) console.log(`  PASS  ${name}`);
  else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

const NOW = "2026-12-04T12:00:00.000Z";
const now = () => NOW;

/** Builds a fetch stub that serves canned bodies by URL substring. */
function stubFetch(
  routes: { match: string; status?: number; body: unknown }[],
  onCall?: (url: string) => void,
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    onCall?.(url);
    const route = routes.find((r) => url.includes(r.match));
    if (!route) {
      return new Response("not found", { status: 404 });
    }
    return new Response(
      typeof route.body === "string" ? route.body : JSON.stringify(route.body),
      {
        status: route.status ?? 200,
        headers: { "content-type": "application/json" },
      },
    );
  }) as typeof fetch;
}

function rawJob(patch: Partial<RawJob> = {}): RawJob {
  return {
    externalId: "ext-1",
    externalUrl: "https://example.com/jobs/1",
    applicationUrl: "https://example.com/jobs/1/apply",
    title: "Software Engineer Intern",
    companyName: "Acme Inc.",
    employmentType: "Internship",
    raw: {},
    ...patch,
  };
}

/* ========================================================================== */
section("Registry");

check(
  "every catalog source has a connector",
  SOURCE_CATALOG.every((s) => getConnector(s.id) !== undefined),
);
check(
  "registry size matches the catalog",
  CONNECTORS.length === SOURCE_CATALOG.length,
  `${CONNECTORS.length} vs ${SOURCE_CATALOG.length}`,
);
check(
  "restricted platforms are placeholders, never scrapers",
  ["linkedin", "indeed", "glassdoor"].every(
    (id) => getConnector(id)!.meta.kind === "PLACEHOLDER",
  ),
);
check(
  "every placeholder documents its access requirement",
  CONNECTORS.filter((c) => c.meta.kind === "PLACEHOLDER").every(
    (c) => (c.meta.accessRequirement ?? "").length > 20,
  ),
);
check(
  "no source is enabled by default without a working connector",
  SOURCE_CATALOG.every((s) => !s.enabledByDefault || s.kind !== "PLACEHOLDER"),
);

/* ========================================================================== */
section("Validation — never store what we cannot justify");

check(
  "a complete job validates",
  validate(rawJob()) === null,
);
check(
  "missing applicationUrl is rejected",
  validate(rawJob({ applicationUrl: "" }))?.field === "applicationUrl",
);
check(
  "a non-http applicationUrl is rejected",
  validate(rawJob({ applicationUrl: "javascript:alert(1)" }))?.field ===
    "applicationUrl",
);
check(
  "missing company is rejected",
  validate(rawJob({ companyName: "" }))?.field === "companyName",
);
check(
  "salary figures with no period are rejected",
  validate(rawJob({ salary: { min: 1000, max: 2000 } }))?.field === "salary",
);
check(
  "inverted salary range is rejected",
  validate(rawJob({ salary: { min: 9000, max: 100, period: "year" } }))
    ?.field === "salary",
);

/* ========================================================================== */
section("Normalisation — unknown stays unknown");

const normalized = normalize(rawJob());
check("a valid job normalises", !isValidationFailure(normalized));

const n = normalized as NormalizedJob;
check("application URL is preserved verbatim", n.applicationUrl === "https://example.com/jobs/1/apply");
check("external URL is preserved verbatim", n.externalUrl === "https://example.com/jobs/1");
check("salary is null when the source gave none", n.salaryMin === null && n.salaryMax === null);
check("deadline is null when the source gave none", n.deadline === null);
check(
  "graduation batch, degree and branch are never invented",
  n.gradBatches.length === 0 && n.degrees.length === 0 && n.branches.length === 0,
);
check("company key ignores legal suffixes", n.companySlug === "acme");

check(
  "an unclassifiable job is rejected, not bucketed",
  isValidationFailure(
    normalize(rawJob({ title: "Zzzz", employmentType: undefined })),
  ),
);

check(
  "type comes from employment type and title, not the description",
  classifyType(
    rawJob({
      title: "Staff Engineer",
      employmentType: "Full-time",
      descriptionText: "We also run a summer internship programme.",
    }),
  ) === "FULL_TIME",
);

check(
  "work mode is UNKNOWN unless stated",
  classifyMode(rawJob({ location: "Berlin, Germany" })) === "UNKNOWN",
);
check(
  "work mode is REMOTE when the source says so",
  classifyMode(rawJob({ workMode: "remote" })) === "REMOTE",
);
check(
  "work mode is HYBRID when the location says so",
  classifyMode(rawJob({ location: "London (Hybrid)" })) === "HYBRID",
);

const salaried = normalize(
  rawJob({ salary: { min: 50000, max: 70000, currency: "USD", period: "year" } }),
) as NormalizedJob;
check(
  "a stated salary is kept exactly",
  salaried.salaryMin === 50000 &&
    salaried.salaryMax === 70000 &&
    salaried.salaryCurrency === "USD" &&
    salaried.salaryPeriod === "year",
);

check(
  "content hash changes when the title changes",
  (normalize(rawJob({ title: "Backend Intern" })) as NormalizedJob)
    .contentHash !== n.contentHash,
);
check(
  "content hash is stable for identical input",
  (normalize(rawJob()) as NormalizedJob).contentHash === n.contentHash,
);

const batch = normalizeBatch([rawJob(), rawJob({ companyName: "" })]);
check(
  "normalizeBatch keeps the good and reports the bad",
  batch.jobs.length === 1 && batch.rejected.length === 1,
);

/* ========================================================================== */
section("Deduplication");

check(
  "tracking parameters do not create false distinctions",
  normalizeUrl("https://x.com/j/1?utm_source=a&b=2") ===
    normalizeUrl("https://x.com/j/1?b=2"),
);
check(
  "trailing slashes are normalised",
  normalizeUrl("https://x.com/j/1/") === normalizeUrl("https://x.com/j/1"),
);
check(
  "different jobs stay different",
  normalizeUrl("https://x.com/j/1") !== normalizeUrl("https://x.com/j/2"),
);

check(
  "title key strips parenthesised qualifiers",
  titleKey("Senior Engineer (Remote)") === titleKey("Senior Engineer"),
);
check(
  "title key keeps genuinely different roles apart",
  titleKey("Senior Engineer") !== titleKey("Junior Engineer"),
);

const jobA = normalize(rawJob()) as NormalizedJob;
const index = buildIndex([
  {
    opportunityId: "opp-1",
    slug: jobA.slug,
    companySlug: jobA.companySlug,
    title: jobA.title,
    location: jobA.location,
    applicationUrl: jobA.applicationUrl,
  },
]);

check(
  "same source + external id short-circuits to the known row",
  findDuplicate(jobA, index, "opp-99")?.reason === "external-id",
);
check(
  "same application URL is a duplicate",
  findDuplicate(
    normalize(
      rawJob({ externalId: "other", title: "Totally Different Title Engineer Intern" }),
    ) as NormalizedJob,
    index,
  )?.reason === "application-url",
);
check(
  "same company + title + location is a duplicate",
  findDuplicate(
    normalize(
      rawJob({
        externalId: "other",
        applicationUrl: "https://elsewhere.com/apply",
        externalUrl: "https://elsewhere.com/job",
      }),
    ) as NormalizedJob,
    index,
  )?.reason === "canonical-slug",
);
check(
  "the same role in a different city is NOT a duplicate",
  findDuplicate(
    normalize(
      rawJob({
        externalId: "other",
        applicationUrl: "https://elsewhere.com/apply",
        externalUrl: "https://elsewhere.com/job",
        location: "Tokyo",
      }),
    ) as NormalizedJob,
    { ...index, byUrl: new Map() },
  ) === null,
);

/* ========================================================================== */
section("Connectors — parsing real payload shapes");

async function runConnectorTest() {
  // Greenhouse: content is HTML-escaped, no deadline field exists.
  const ghFetch = stubFetch([
    {
      match: "greenhouse.io",
      body: {
        jobs: [
          {
            id: 123,
            title: "Frontend Engineering Intern",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/123",
            updated_at: "2026-11-01T10:00:00-05:00",
            first_published: "2026-10-01T10:00:00-04:00",
            content: "&lt;p&gt;Build &amp;amp; ship things.&lt;/p&gt;",
            location: { name: "Remote - Germany" },
            offices: [{ name: "Remote", location: "Berlin, Berlin, Germany" }],
            departments: [{ name: "Engineering" }],
          },
        ],
      },
    },
  ]);

  const gh = await greenhouseConnector.fetchJobs({
    board: { boardIdentifier: "acme" },
    http: createHttpClient({ minIntervalMs: 0, fetchImpl: ghFetch }),
    logger: silentLogger(),
    limit: 100,
  });

  check("greenhouse parses a posting", gh.jobs.length === 1);
  check(
    "greenhouse unescapes its HTML content",
    gh.jobs[0].descriptionText?.includes("Build & ship things") === true,
    gh.jobs[0].descriptionText,
  );
  check(
    "greenhouse extracts country from the office",
    gh.jobs[0].country === "Germany",
  );
  check(
    "greenhouse never sets a deadline (the API has no such field)",
    gh.jobs[0].deadline === undefined,
  );

  // Lever: structured salary with an explicit interval.
  const leverFetch = stubFetch([
    {
      match: "api.lever.co",
      body: [
        {
          id: "abc",
          text: "Customer Success Manager",
          hostedUrl: "https://jobs.lever.co/acme/abc",
          applyUrl: "https://jobs.lever.co/acme/abc/apply",
          createdAt: 1764240000000,
          workplaceType: "hybrid",
          country: "US",
          categories: { location: "Atlanta, Georgia", commitment: "Full Time" },
          salaryRange: {
            min: 85000,
            max: 175000,
            currency: "USD",
            interval: "per-year-salary",
          },
          lists: [{ text: "What you'll do", content: "<ul><li>Things</li></ul>" }],
        },
      ],
    },
  ]);

  const lever = await leverConnector.fetchJobs({
    board: { boardIdentifier: "acme" },
    http: createHttpClient({ minIntervalMs: 0, fetchImpl: leverFetch }),
    logger: silentLogger(),
    limit: 100,
  });

  check("lever parses a posting", lever.jobs.length === 1);
  check(
    "lever maps per-year-salary to a year period",
    lever.jobs[0].salary?.period === "year" &&
      lever.jobs[0].salary?.min === 85000,
  );
  check("lever reads workplaceType", lever.jobs[0].workMode === "hybrid");
  check(
    "lever prefers applyUrl for the application link",
    lever.jobs[0].applicationUrl === "https://jobs.lever.co/acme/abc/apply",
  );

  // Lever with an unparseable interval must not emit a salary.
  const leverNoPeriod = stubFetch([
    {
      match: "api.lever.co",
      body: [
        {
          id: "x",
          text: "Engineer",
          hostedUrl: "https://jobs.lever.co/acme/x",
          salaryRange: { min: 100, max: 200, currency: "USD" },
        },
      ],
    },
  ]);
  const leverNp = await leverConnector.fetchJobs({
    board: { boardIdentifier: "acme" },
    http: createHttpClient({ minIntervalMs: 0, fetchImpl: leverNoPeriod }),
    logger: silentLogger(),
    limit: 10,
  });
  check(
    "lever drops a salary range with no interval rather than guessing",
    leverNp.jobs[0].salary === undefined,
  );

  // Ashby: compensation only when the employer opts in.
  const ashbyFetch = stubFetch([
    {
      match: "ashbyhq.com",
      body: {
        jobs: [
          {
            id: "a1",
            title: "Security Engineer",
            jobUrl: "https://jobs.ashbyhq.com/acme/a1",
            applyUrl: "https://jobs.ashbyhq.com/acme/a1/application",
            isRemote: true,
            employmentType: "FullTime",
            publishedAt: "2026-04-07T17:12:35.753+00:00",
            department: "Engineering",
            compensation: {
              summaryComponents: [
                {
                  compensationType: "Salary",
                  interval: "YEAR",
                  currencyCode: "USD",
                  minValue: 180000,
                  maxValue: 220000,
                },
                { compensationType: "EquityPercentage", interval: "NONE" },
              ],
            },
          },
          {
            id: "a2",
            title: "Designer",
            jobUrl: "https://jobs.ashbyhq.com/acme/a2",
            isRemote: false,
          },
        ],
      },
    },
  ]);

  const ashby = await ashbyConnector.fetchJobs({
    board: { boardIdentifier: "acme" },
    http: createHttpClient({ minIntervalMs: 0, fetchImpl: ashbyFetch }),
    logger: silentLogger(),
    limit: 100,
  });

  check("ashby parses postings", ashby.jobs.length === 2);
  check(
    "ashby takes only the Salary component",
    ashby.jobs[0].salary?.min === 180000 && ashby.jobs[0].salary?.period === "year",
  );
  check(
    "ashby leaves compensation unset when the employer did not publish it",
    ashby.jobs[1].salary === undefined,
  );
  check(
    "ashby isRemote=false does not become ONSITE",
    ashby.jobs[1].workMode === undefined,
  );

  // Workable: locations array, real account name.
  const workableFetch = stubFetch([
    {
      match: "workable.com",
      body: {
        name: "Moneyfarm",
        jobs: [
          {
            title: "Copywriter UK",
            shortcode: "D16FE80C83",
            employment_type: "Full-time",
            telecommuting: false,
            url: "https://apply.workable.com/j/D16FE80C83",
            application_url: "https://apply.workable.com/j/D16FE80C83/apply",
            published_on: "2026-11-16",
            country: "United Kingdom",
            city: "London",
            description: "<p>Write words.</p>",
          },
        ],
      },
    },
  ]);

  const workable = await workableConnector.fetchJobs({
    board: { boardIdentifier: "moneyfarm" },
    http: createHttpClient({ minIntervalMs: 0, fetchImpl: workableFetch }),
    logger: silentLogger(),
    limit: 100,
  });

  check("workable parses a posting", workable.jobs.length === 1);
  check(
    "workable prefers the account's real name over the slug",
    workable.jobs[0].companyName === "Moneyfarm",
  );
  check(
    "workable builds a location from city and country",
    workable.jobs[0].location === "London, United Kingdom",
  );

  // Workable reuses one shortcode across every location a role is open in.
  // Without a discriminator these collapse into a single listing.
  const multiLocation = stubFetch([
    {
      match: "workable.com",
      body: {
        name: "Moneyfarm",
        jobs: [
          {
            title: "Lead Data Engineer",
            shortcode: "SHARED1",
            url: "https://apply.workable.com/j/SHARED1",
            city: "Milan",
            country: "Italy",
          },
          {
            title: "Lead Data Engineer",
            shortcode: "SHARED1",
            url: "https://apply.workable.com/j/SHARED1",
            city: "Cagliari",
            country: "Italy",
          },
        ],
      },
    },
  ]);

  const multi = await workableConnector.fetchJobs({
    board: { boardIdentifier: "moneyfarm" },
    http: createHttpClient({ minIntervalMs: 0, fetchImpl: multiLocation }),
    logger: silentLogger(),
    limit: 100,
  });

  check(
    "workable collapses a multi-location role into one posting",
    multi.jobs.length === 1 && multi.jobs[0].externalId === "SHARED1",
    multi.jobs.map((j) => j.externalId).join(" / "),
  );
  check(
    "workable keeps every location on the combined posting",
    (multi.jobs[0].location ?? "").includes("Milan") &&
      (multi.jobs[0].location ?? "").includes("Cagliari"),
    multi.jobs[0].location,
  );
  check(
    "workable says it combined rows rather than doing it silently",
    multi.warnings.some((w) => w.includes("Combined 2 location rows")),
  );
  check(
    "workable keeps every raw row for a combined posting",
    Array.isArray(multi.jobs[0].raw) &&
      (multi.jobs[0].raw as unknown[]).length === 2,
  );

  const multiStore = new MemoryIngestionStore();
  await multiStore.addBoard({
    sourceId: "workable",
    boardIdentifier: "moneyfarm",
    enabled: true,
  });
  const multiRun = await runSync({
    sourceId: "workable",
    store: multiStore,
    now,
    fetchImpl: multiLocation,
  });
  check(
    "a multi-location role becomes one listing, not a silently overwritten row",
    multiRun.itemsCreated === 1 && multiRun.itemsUpdated === 0,
    `created=${multiRun.itemsCreated} updated=${multiRun.itemsUpdated}`,
  );

  /*
   * The configured cap is a ceiling, not a default.
   *
   * A queue job carries its own per-board limit in its payload, so a job
   * enqueued before an operator lowered the cap — or a retry of one after
   * a worker restart — would otherwise run at the number it was created
   * with. These checks pin the clamp at the one place every invocation
   * passes through, and pin the warning too: a cap that silently applies
   * looks identical to a caller whose number was honoured.
   */
  section("Execution-time cap on items per board");

  const capFetch = stubFetch([
    {
      match: "boards-api.greenhouse.io",
      body: {
        jobs: Array.from({ length: 6 }, (_, i) => ({
          id: 9000 + i,
          title: `Capped Engineer ${i + 1}`,
          absolute_url: `https://boards.greenhouse.io/capco/jobs/${9000 + i}`,
          updated_at: "2026-12-01T00:00:00Z",
          location: { name: "Bengaluru, India" },
          content: "<p>A role.</p>",
        })),
      },
    },
  ]);

  const capStore = new MemoryIngestionStore();
  await capStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "capco",
    enabled: true,
  });
  await capStore.updateSourceHealth("greenhouse", { maxItemsPerRun: 2 });

  const overRun = await runSync({
    sourceId: "greenhouse",
    store: capStore,
    now,
    fetchImpl: capFetch,
    // Three times the configured ceiling, as a stale queue job would carry.
    limitPerBoard: 6,
  });

  check(
    "a caller asking for more than the configured cap reads only the cap",
    overRun.itemsFetched === 2 && overRun.itemsCreated === 2,
    `fetched=${overRun.itemsFetched} created=${overRun.itemsCreated} (cap 2, requested 6, board had 6)`,
  );
  check(
    "the run says the cap was applied rather than clamping silently",
    overRun.warnings.some(
      (w) => w.includes("Requested 6") && w.includes("configured for 2"),
    ),
    overRun.warnings.join(" | ") || "(no warnings)",
  );

  const underStore = new MemoryIngestionStore();
  await underStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "capco",
    enabled: true,
  });
  await underStore.updateSourceHealth("greenhouse", { maxItemsPerRun: 5 });

  const underRun = await runSync({
    sourceId: "greenhouse",
    store: underStore,
    now,
    fetchImpl: capFetch,
    limitPerBoard: 3,
  });

  check(
    "a caller asking for less than the cap still gets the smaller number",
    underRun.itemsFetched === 3,
    `fetched=${underRun.itemsFetched} (cap 5, requested 3)`,
  );
  check(
    "no clamp warning when the caller stayed within the cap",
    !underRun.warnings.some((w) => w.includes("configured for")),
    underRun.warnings.join(" | ") || "(no warnings)",
  );

  const defaultStore = new MemoryIngestionStore();
  await defaultStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "capco",
    enabled: true,
  });
  await defaultStore.updateSourceHealth("greenhouse", { maxItemsPerRun: 4 });

  const defaultRun = await runSync({
    sourceId: "greenhouse",
    store: defaultStore,
    now,
    fetchImpl: capFetch,
  });

  check(
    "a caller naming no limit still gets the configured cap",
    defaultRun.itemsFetched === 4,
    `fetched=${defaultRun.itemsFetched} (cap 4, no limit requested)`,
  );

  // Recruitee: drafts must not be ingested.
  const recruiteeFetch = stubFetch([
    {
      match: "recruitee.com",
      body: {
        offers: [
          {
            id: 1,
            title: "Go Developer",
            status: "published",
            careers_url: "https://acme.recruitee.com/o/go-dev",
            careers_apply_url: "https://acme.recruitee.com/o/go-dev/c/new",
            published_at: "2026-09-01 14:20:46 UTC",
            remote: true,
            city: "Zurich",
            country: "Switzerland",
          },
          {
            id: 2,
            title: "Draft Role",
            status: "draft",
            careers_url: "https://acme.recruitee.com/o/draft",
          },
        ],
      },
    },
  ]);

  const recruitee = await recruiteeConnector.fetchJobs({
    board: { boardIdentifier: "acme" },
    http: createHttpClient({ minIntervalMs: 0, fetchImpl: recruiteeFetch }),
    logger: silentLogger(),
    limit: 100,
  });

  check(
    "recruitee skips unpublished offers",
    recruitee.jobs.length === 1 && recruitee.jobs[0].title === "Go Developer",
  );
  check(
    "recruitee warns about what it skipped",
    recruitee.warnings.some((w) => w.includes("unpublished")),
  );
  check(
    "recruitee parses its non-ISO timestamps",
    recruitee.jobs[0].postedAt?.startsWith("2026-09-01") === true,
    recruitee.jobs[0].postedAt,
  );

  /* ====================================================================== */
  section("HTTP — retries, backoff, and permanent failures");

  let attempts = 0;
  const flaky = (async () => {
    attempts++;
    if (attempts < 3) return new Response("boom", { status: 503 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const retryClient = createHttpClient({
    minIntervalMs: 0,
    maxRetries: 3,
    fetchImpl: flaky,
  });
  const retried = await retryClient.getJson<{ ok: boolean }>("https://x.test/a");
  check("transient 5xx is retried to success", retried.ok === true && attempts === 3);

  let notFoundAttempts = 0;
  const missing = (async () => {
    notFoundAttempts++;
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  try {
    await createHttpClient({
      minIntervalMs: 0,
      maxRetries: 3,
      fetchImpl: missing,
    }).getJson("https://x.test/missing");
    check("404 throws", false);
  } catch (error) {
    check(
      "404 is not retried — a missing board is a permanent answer",
      notFoundAttempts === 1 &&
        (error as Error).name === "BoardNotFoundError",
      `attempts=${notFoundAttempts}`,
    );
  }

  let rateLimited = 0;
  const limited = (async () => {
    rateLimited++;
    if (rateLimited === 1) {
      return new Response("slow down", {
        status: 429,
        headers: { "retry-after": "0" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  await createHttpClient({
    minIntervalMs: 0,
    maxRetries: 2,
    fetchImpl: limited,
  }).getJson("https://x.test/limited");
  check("429 is retried after Retry-After", rateLimited === 2);

  /* ====================================================================== */
  section("Pipeline — ingest, dedupe, lifecycle");

  const store = new MemoryIngestionStore();
  await store.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "acme",
    enabled: true,
    companyName: "Acme",
  });

  const twoJobs = stubFetch([
    {
      match: "greenhouse.io",
      body: {
        jobs: [
          {
            id: 1,
            title: "Backend Engineer",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
            content: "&lt;p&gt;One&lt;/p&gt;",
            location: { name: "Remote" },
            metadata: [],
          },
          {
            id: 2,
            title: "Frontend Intern",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/2",
            content: "&lt;p&gt;Two&lt;/p&gt;",
            location: { name: "Berlin" },
            metadata: [],
          },
        ],
      },
    },
  ]);

  const first = await runSync({
    sourceId: "greenhouse",
    store,
    now,
    fetchImpl: twoJobs,
  });

  check("first sync succeeds", first.status === "SUCCESS", first.error);
  check("first sync creates both jobs", first.itemsCreated === 2, String(first.itemsCreated));
  check("first sync closes nothing", first.itemsClosed === 0);

  // Re-running with identical data must not churn.
  const second = await runSync({
    sourceId: "greenhouse",
    store,
    now,
    fetchImpl: twoJobs,
  });
  check(
    "re-ingesting identical data creates nothing new",
    second.itemsCreated === 0 && second.itemsUnchanged === 2,
    `created=${second.itemsCreated} unchanged=${second.itemsUnchanged}`,
  );

  // One job disappears from the feed.
  const oneJob = stubFetch([
    {
      match: "greenhouse.io",
      body: {
        jobs: [
          {
            id: 1,
            title: "Backend Engineer",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
            content: "&lt;p&gt;One&lt;/p&gt;",
            location: { name: "Remote" },
          },
        ],
      },
    },
  ]);

  const third = await runSync({
    sourceId: "greenhouse",
    store,
    now,
    fetchImpl: oneJob,
  });
  check("a vanished listing is closed", third.itemsClosed === 1, String(third.itemsClosed));

  const afterClose = await store.countOpportunities();
  check(
    "closed listing is marked CLOSED, not deleted",
    afterClose.byLifecycle.CLOSED === 1 && afterClose.total === 2,
    JSON.stringify(afterClose.byLifecycle),
  );

  // It comes back.
  const fourth = await runSync({
    sourceId: "greenhouse",
    store,
    now,
    fetchImpl: twoJobs,
  });
  check("a returning listing reopens", fourth.itemsReopened === 1, String(fourth.itemsReopened));

  const afterReopen = await store.countOpportunities();
  check(
    "reopened listing is no longer CLOSED",
    (afterReopen.byLifecycle.CLOSED ?? 0) === 0,
    JSON.stringify(afterReopen.byLifecycle),
  );

  // A content change is an update, not a new row.
  const edited = stubFetch([
    {
      match: "greenhouse.io",
      body: {
        jobs: [
          {
            id: 1,
            title: "Backend Engineer",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1",
            content: "&lt;p&gt;Completely rewritten description&lt;/p&gt;",
            location: { name: "Remote" },
          },
          {
            id: 2,
            title: "Frontend Intern",
            absolute_url: "https://job-boards.greenhouse.io/acme/jobs/2",
            content: "&lt;p&gt;Two&lt;/p&gt;",
            location: { name: "Berlin" },
          },
        ],
      },
    },
  ]);

  const fifth = await runSync({
    sourceId: "greenhouse",
    store,
    now,
    fetchImpl: edited,
  });
  check(
    "a changed description is an update, not a duplicate",
    fifth.itemsUpdated === 1 && fifth.itemsCreated === 0,
    `updated=${fifth.itemsUpdated} created=${fifth.itemsCreated}`,
  );

  /* ---- the critical safety property ---- */
  const allFail = (async () => new Response("down", { status: 500 })) as typeof fetch;
  const outage = await runSync({
    sourceId: "greenhouse",
    store,
    now,
    fetchImpl: allFail,
  });

  check("a total outage fails the run", outage.status === "FAILED");
  check(
    "an outage does NOT close the catalog",
    outage.itemsClosed === 0 &&
      outage.warnings.some((w) =>
        w.toLowerCase().includes("skipped close-missing"),
      ),
  );

  const afterOutage = await store.countOpportunities();
  check(
    "listings survive an outage",
    afterOutage.total === 2 && (afterOutage.byLifecycle.CLOSED ?? 0) === 0,
    JSON.stringify(afterOutage.byLifecycle),
  );

  /* ---- a partial board selection must not close other boards ---- */
  // Regression: closeMissing matches on sourceId, not board. Syncing one
  // board of a source was marking every OTHER board's listings as gone.
  const twoBoardStore = new MemoryIngestionStore();
  await twoBoardStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "alpha",
    enabled: true,
    companyName: "Alpha",
  });
  await twoBoardStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "beta",
    enabled: true,
    companyName: "Beta",
  });

  const perBoardFeed = (board: string, id: number) =>
    stubFetch([
      {
        match: `boards/${board}/`,
        body: {
          jobs: [
            {
              id,
              title: `Engineer at ${board}`,
              absolute_url: `https://job-boards.greenhouse.io/${board}/jobs/${id}`,
              location: { name: "Remote" },
              content: "&lt;p&gt;Work&lt;/p&gt;",
            },
          ],
        },
      },
    ]);

  await runSync({
    sourceId: "greenhouse",
    store: twoBoardStore,
    boardIdentifiers: ["alpha"],
    now,
    fetchImpl: perBoardFeed("alpha", 501),
  });
  await runSync({
    sourceId: "greenhouse",
    store: twoBoardStore,
    boardIdentifiers: ["beta"],
    now,
    fetchImpl: perBoardFeed("beta", 502),
  });

  const twoBoardCounts = await twoBoardStore.countOpportunities();
  check(
    "syncing one board does not close another board's listings",
    twoBoardCounts.total === 2 && (twoBoardCounts.byLifecycle.CLOSED ?? 0) === 0,
    JSON.stringify(twoBoardCounts.byLifecycle),
  );

  const partialRun = await runSync({
    sourceId: "greenhouse",
    store: twoBoardStore,
    boardIdentifiers: ["alpha"],
    now,
    fetchImpl: perBoardFeed("alpha", 501),
  });
  check(
    "a partial board sync says why it skipped close-missing",
    partialRun.warnings.some((w) =>
      w.toLowerCase().includes("skipped close-missing"),
    ),
    partialRun.warnings.join(" | "),
  );
  check(
    "a partial board sync closes nothing",
    partialRun.itemsClosed === 0,
    String(partialRun.itemsClosed),
  );

  /* ---- cross-source dedup ---- */
  const dedupeStore = new MemoryIngestionStore();
  await dedupeStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "acme",
    enabled: true,
    companyName: "Acme Inc.",
  });
  await dedupeStore.addBoard({
    sourceId: "lever",
    boardIdentifier: "acme",
    enabled: true,
    companyName: "Acme Incorporated",
  });

  const sharedUrl = "https://acme.com/careers/backend-engineer";

  await runSync({
    sourceId: "greenhouse",
    store: dedupeStore,
    now,
    fetchImpl: stubFetch([
      {
        match: "greenhouse.io",
        body: {
          jobs: [
            {
              id: 10,
              title: "Backend Engineer",
              absolute_url: sharedUrl,
              location: { name: "Remote" },
              content: "&lt;p&gt;x&lt;/p&gt;",
            },
          ],
        },
      },
    ]),
  });

  const leverRun = await runSync({
    sourceId: "lever",
    store: dedupeStore,
    now,
    fetchImpl: stubFetch([
      {
        match: "api.lever.co",
        body: [
          {
            id: "lev-10",
            text: "Backend Engineer",
            hostedUrl: sharedUrl,
            categories: { location: "Remote", commitment: "Full Time" },
          },
        ],
      },
    ]),
  });

  check(
    "the same job on two sources merges into one listing",
    leverRun.duplicatesMerged === 1 && leverRun.itemsCreated === 0,
    `merged=${leverRun.duplicatesMerged} created=${leverRun.itemsCreated}`,
  );

  const dedupeCounts = await dedupeStore.countOpportunities();
  check(
    "one canonical listing with two source references",
    dedupeCounts.total === 1 && dedupeCounts.multiSource === 1,
    JSON.stringify(dedupeCounts),
  );

  check(
    "both source references are retained",
    dedupeStore.getSourceRefs().length === 2,
  );
  check(
    "the raw payload is stored verbatim for each source",
    dedupeStore.getRawPayload("greenhouse", "10") !== undefined &&
      dedupeStore.getRawPayload("lever", "lev-10") !== undefined,
  );

  /* ---- placeholder sources fail loudly ---- */
  const placeholderStore = new MemoryIngestionStore();
  const blocked = await runSync({
    sourceId: "linkedin",
    store: placeholderStore,
    now,
    fetchImpl: stubFetch([]),
  });
  check("a placeholder source fails rather than returning nothing", blocked.status === "FAILED");
  check(
    "the failure explains the access requirement",
    (blocked.error ?? "").includes("partner"),
    blocked.error,
  );

  /* ---- a dead board is disabled, not retried forever ---- */
  const boardStore = new MemoryIngestionStore();
  const deadBoard = await boardStore.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "gone",
    enabled: true,
  });
  await runSync({
    sourceId: "greenhouse",
    store: boardStore,
    now,
    fetchImpl: (async () => new Response("no", { status: 404 })) as typeof fetch,
  });
  const boards = await boardStore.listBoards("greenhouse");
  check(
    "a 404 board is auto-disabled",
    boards.find((b) => b.id === deadBoard.id)?.enabled === false,
  );

  /* ---- expiry ---- */
  const expiryStore = new MemoryIngestionStore();
  await expiryStore.upsertJob({
    job: {
      ...(normalize(rawJob({ deadline: "2020-01-01T00:00:00.000Z" })) as NormalizedJob),
    },
    sourceId: "greenhouse",
    now: NOW,
  });
  const expired = await expiryStore.expirePastDeadline(NOW);
  check("a past deadline expires the listing", expired === 1);

  await expiryStore.upsertJob({
    job: normalize(rawJob({ externalId: "no-deadline" })) as NormalizedJob,
    sourceId: "greenhouse",
    now: NOW,
  });
  const expiredAgain = await expiryStore.expirePastDeadline(NOW);
  check(
    "a listing with no deadline never expires",
    expiredAgain === 0,
    String(expiredAgain),
  );

  /* ---- sync run bookkeeping ---- */
  const runs = await store.listSyncRuns();
  check("every sync writes a run record", runs.length >= 6, String(runs.length));
  check(
    "run records carry counts",
    runs.every((r) => typeof r.itemsFetched === "number"),
  );
  check(
    "failed runs record an error",
    runs.some((r) => r.status === "FAILED"),
  );
}

/* ========================================================================== */

function silentLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  };
}

section("Source health");

check("a clean run is healthy", deriveHealth("SUCCESS", 0) === "HEALTHY");
check("a partial run degrades", deriveHealth("PARTIAL", 0) === "DEGRADED");
check("one failure degrades", deriveHealth("FAILED", 1) === "DEGRADED");
check("three failures is failing", deriveHealth("FAILED", 3) === "FAILING");

/* ========================================================================== */
section("ATS detection");

check(
  "detects Greenhouse from a board URL",
  detectFromUrl("https://boards.greenhouse.io/vercel")?.boardIdentifier ===
    "vercel",
);
check(
  "detects Greenhouse from the newer job-boards host",
  detectFromUrl("https://job-boards.greenhouse.io/stripe/jobs/123")
    ?.boardIdentifier === "stripe",
);
check(
  "detects Lever",
  detectFromUrl("https://jobs.lever.co/leverdemo/abc")?.sourceId === "lever",
);
check(
  "detects Ashby",
  detectFromUrl("https://jobs.ashbyhq.com/ramp/xyz")?.boardIdentifier === "ramp",
);
check(
  "detects Recruitee from a subdomain",
  detectFromUrl("https://jobtome.recruitee.com/o/role")?.boardIdentifier ===
    "jobtome",
);
check(
  "detects SmartRecruiters",
  detectFromUrl("https://jobs.smartrecruiters.com/Ubisoft/744000")
    ?.boardIdentifier === "Ubisoft",
);
check(
  "ignores a non-ATS URL",
  detectFromUrl("https://example.com/careers") === null,
);

/* ======================================================================== */
section("MLH — schema.org microdata");

/*
 * A trimmed copy of the real markup, including the pieces that make naive
 * parsing wrong: the event name lives in an <h4> rather than in an
 * itemProp, while `itemProp="name"` belongs to the nested Place — and MLH
 * injects an HTML comment inside it.
 */
const MLH_HTML = `
<a itemScope="" itemType="https://schema.org/Event">
  <meta itemProp="url" content="https://s3.hackprix.tech/"/>
  <meta itemProp="eventAttendanceMode" content="https://schema.org/OfflineEventAttendanceMode"/>
  <meta itemProp="isAccessibleForFree" content="true"/>
  <meta itemProp="startDate" content="2026-06-13T12:00:00Z"/>
  <meta itemProp="endDate" content="2026-06-14T23:59:59Z"/>
  <div itemProp="location" itemScope="" itemType="https://schema.org/Place">
    <span itemProp="name">Hyderabad<!-- -->, Telangana</span>
    <div itemProp="address" itemScope="" itemType="https://schema.org/PostalAddress">
      <meta itemProp="addressLocality" content="Hyderabad"/>
      <meta itemProp="addressRegion" content="Telangana"/>
      <meta itemProp="addressCountry" content="IN"/>
    </div>
  </div>
  <h4 class="font-bold line-clamp-2">HackPrix Season 3</h4>
</a>
<a itemScope="" itemType="https://schema.org/Event">
  <meta itemProp="url" content="https://events.mlh.io/events/14302-ghw"/>
  <meta itemProp="eventAttendanceMode" content="https://schema.org/OnlineEventAttendanceMode"/>
  <meta itemProp="startDate" content="2026-01-05T00:00:00Z"/>
  <h4 class="font-bold">Global Hack Week: Hacking for Good</h4>
</a>`;

const mlhEvents = parseEvents(MLH_HTML);

check("parses both events", mlhEvents.length === 2, String(mlhEvents.length));
check(
  "takes the name from the heading, not the nested Place",
  mlhEvents[0]?.name === "HackPrix Season 3",
  mlhEvents[0]?.name,
);
check(
  "reads the registration URL",
  mlhEvents[0]?.url === "https://s3.hackprix.tech/",
);
check(
  "reads the ISO country from the postal address",
  mlhEvents[0]?.country === "IN",
  mlhEvents[0]?.country,
);
check(
  "reads locality and region",
  mlhEvents[0]?.locality === "Hyderabad" && mlhEvents[0]?.region === "Telangana",
);
check("reads the start date", mlhEvents[0]?.startDate === "2026-06-13T12:00:00Z");
check(
  "an online event with no address parses without one",
  mlhEvents[1]?.country === undefined &&
    mlhEvents[1]?.attendanceMode?.includes("Online") === true,
);
check(
  "an event with no url is skipped rather than half-built",
  parseEvents('<a itemType="https://schema.org/Event"><h4>No link</h4></a>')
    .length === 0,
);
check(
  "markup with no Event microdata yields nothing",
  parseEvents("<html><body><p>Season page redesigned.</p></body></html>")
    .length === 0,
);

check(
  "a domain becomes the board slug an ATS would use",
  slugFromWebsite("https://www.razorpay.com/") === "razorpay",
);
check(
  "a two-part suffix does not become the slug",
  slugFromWebsite("https://infosys.co.in/careers") === "infosys",
  String(slugFromWebsite("https://infosys.co.in/careers")),
);
check(
  "a page hosted on someone else's platform is refused",
  slugFromWebsite("https://someone.github.io/") === null,
);
check(
  "an IP address is refused",
  slugFromWebsite("http://203.0.113.5/jobs") === null,
);

check(
  "detects an embedded board in page HTML",
  detectFromHtml(
    '<html><script src="https://boards.greenhouse.io/embed/job_board/js?for=acmecorp"></script></html>',
  )?.boardIdentifier === "acmecorp",
);
check(
  "prefers the most-referenced board in a page",
  detectFromHtml(
    `<a href="https://jobs.lever.co/realco/1">a</a>
     <a href="https://jobs.lever.co/realco/2">b</a>
     <a href="https://jobs.ashbyhq.com/oneoff/3">c</a>`,
  )?.boardIdentifier === "realco",
);
check(
  "page detection is less confident than a direct board URL",
  (detectFromHtml('<a href="https://jobs.lever.co/x/1">a</a>')?.confidence ?? 1) <
    (detectFromUrl("https://jobs.lever.co/x")?.confidence ?? 0),
);

/* ========================================================================== */

runConnectorTest()
  .then(() => {
    console.log(
      failures === 0
        ? `\nAll ${checks} checks passed.\n`
        : `\n${failures} of ${checks} checks FAILED.\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((error) => {
    console.error("\nHarness crashed:", error);
    process.exit(1);
  });
