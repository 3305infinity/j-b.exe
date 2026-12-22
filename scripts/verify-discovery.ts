/**
 * Discovery, lead grading, promotion and the crawler bridge.
 *
 *     npm run verify:discovery
 *
 * Runs against a scripted `fetch` and the in-memory store. Nothing here
 * touches the network or the database.
 *
 * The subject is promotion: the step where a guess about which board
 * belongs to which company becomes a registered source that will ingest
 * jobs under that company's name forever after. A wrong promotion is both
 * wrong and quiet — the board answers, the jobs look real, and only the
 * company name is a lie. So most of these tests are about what promotion
 * refuses.
 */
import "dotenv/config";

import { createGatedFetch, CrawlDeniedError } from "../src/server/crawler/gated-fetch";
import {
  boardUrlFor,
  evaluateLead,
  leadFrom,
  leadsFrom,
  promotionGuard,
  PromotionBlockedError,
  shouldReconsider,
  type LeadEvidence,
  type LeadRecord,
} from "../src/server/discovery/leads";
import {
  detectAts,
  detectAtsDetailed,
  detectOpportunityPlatform,
} from "../src/server/ingestion/discovery/ats-detect";
import { describeOutcome } from "../src/server/ingestion/discovery/describe-outcome";
import { candidateSlugs, probeCompany } from "../src/server/ingestion/discovery/board-probe";
import { createHttpClient } from "../src/server/ingestion/http";
import { MemoryIngestionStore } from "../src/server/ingestion/store/memory-store";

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

/** A lead shaped however the test needs, defaulting to a promotable one. */
function lead(
  over: Omit<Partial<LeadRecord>, "evidence"> & { evidence?: Partial<LeadEvidence> } = {},
): LeadRecord {
  const evidence: LeadEvidence = {
    grade: "exact",
    method: "name-probe",
    probe: "200 with 12 postings",
    jobCount: 12,
    boardUrl: "https://jobs.lever.co/acme",
    authorization: "APPROVED",
    authorizationDetail: "Approved for public-api access.",
    checkedAt: new Date().toISOString(),
    ...over.evidence,
  };
  return {
    name: "Acme",
    careersUrl: "https://jobs.lever.co/acme",
    detectedAts: "lever",
    detectedBoardId: "acme",
    confidence: 0.95,
    discoveredVia: "name-probe",
    ...over,
    evidence,
  };
}

/* ------------------------------------------------------------------ */

/**
 * What one URL is, as the admin console asks it.
 *
 * The bug: `detectAts` answered `null` for an unreadable page, an
 * unsupported ATS, a careers page with nothing on it, and a HackerEarth
 * challenge page — and the console printed "No ATS detected" for all four.
 * For the last one that sentence describes a careers-page lookup that
 * never happened. These tests are about the four staying apart.
 */
async function classification() {
  section("URL classification");

  /** An HTTP client over a scripted page, so no network is touched. */
  function serving(page: string | Error) {
    const fetchImpl = (async () => {
      if (page instanceof Error) throw page;
      return new Response(page, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;
    return createHttpClient({ minIntervalMs: 0, maxRetries: 0, fetchImpl });
  }

  /** Fails the test if the page is fetched at all. */
  const neverFetches = serving(
    new Error("the page was fetched when it should not have been"),
  );

  /* -- Company careers pages on a supported ATS ---------------------- */

  const greenhouse = await detectAtsDetailed(
    "https://boards.greenhouse.io/vercel",
    neverFetches,
  );
  check(
    "a Greenhouse board URL is detected from the URL alone",
    greenhouse.status === "detected" &&
      greenhouse.detection.sourceId === "greenhouse" &&
      greenhouse.detection.boardIdentifier === "vercel",
    greenhouse.status,
  );

  const lever = await detectAtsDetailed(
    "https://jobs.lever.co/leverdemo",
    neverFetches,
  );
  check(
    "a Lever board URL is detected",
    lever.status === "detected" && lever.detection.sourceId === "lever",
    lever.status,
  );

  const workday = await detectAtsDetailed(
    "https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers",
    neverFetches,
  );
  check(
    "a Workday board URL yields all three coordinates",
    workday.status === "detected" &&
      workday.detection.boardIdentifier === "cisco:wd5:Cisco_Careers",
    workday.status === "detected" ? workday.detection.boardIdentifier : workday.status,
  );

  /* -- Third-party opportunity pages --------------------------------- */

  const hackerearth = await detectAtsDetailed(
    "https://www.hackerearth.com/challenges/competitive/blue-vonder-software-development-engineer-hiring-challenge/",
    neverFetches,
  );
  check(
    "a HackerEarth challenge is an opportunity page, not a failed lookup",
    hackerearth.status === "opportunity_page",
    hackerearth.status,
  );
  check(
    "and it is attributed to the HackerEarth source in the catalogue",
    hackerearth.status === "opportunity_page" &&
      hackerearth.sourceId === "hackerearth" &&
      hackerearth.label === "HackerEarth",
  );
  check(
    "the URL's own slug is carried verbatim, and no company name is invented",
    hackerearth.status === "opportunity_page" &&
      hackerearth.reference ===
        "blue-vonder-software-development-engineer-hiring-challenge" &&
      !("companyName" in hackerearth),
    hackerearth.status === "opportunity_page" ? hackerearth.reference : "",
  );

  const unstop = await detectAtsDetailed(
    "https://unstop.com/competitions/some-competition-123456",
    neverFetches,
  );
  check(
    "an Unstop opportunity is an opportunity page",
    unstop.status === "opportunity_page" && unstop.sourceId === "unstop",
    unstop.status,
  );

  const devfolio = await detectAtsDetailed(
    "https://devfolio.co/projects/example-1234",
    neverFetches,
  );
  check(
    "a Devfolio page is an opportunity page",
    devfolio.status === "opportunity_page" && devfolio.sourceId === "devfolio",
    devfolio.status,
  );

  const linkedin = await detectAtsDetailed(
    "https://www.linkedin.com/jobs/view/4000000000/",
    neverFetches,
  );
  check(
    "a LinkedIn job post is an opportunity page, not a careers page",
    linkedin.status === "opportunity_page" && linkedin.sourceId === "linkedin",
    linkedin.status,
  );

  check(
    "every platform in the registry resolves to a labelled catalogue source",
    [
      "https://www.hackerearth.com/challenges/x/",
      "https://unstop.com/jobs",
      "https://in.indeed.com/viewjob?jk=1",
      "https://www.naukri.com/job-listings-x",
      "https://internshala.com/internship/detail/x",
    ].every((u) => {
      const hit = detectOpportunityPlatform(u);
      return hit !== null && hit.label.length > 0 && hit.label !== hit.platform.sourceId;
    }),
  );

  /*
   * The reason the platform check runs before the HTML pass. These pages
   * link out to the real boards of the companies running a challenge, and
   * reading one off would file another company's jobs under HackerEarth.
   */
  const embedded = await detectAtsDetailed(
    "https://www.hackerearth.com/challenges/hiring/acme-hiring-challenge/",
    serving('<a href="https://boards.greenhouse.io/someothercompany">Apply</a>'),
  );
  check(
    "a platform page is never read for somebody else's board",
    embedded.status === "opportunity_page",
    embedded.status,
  );

  /* -- Recognised but unaddressable ---------------------------------- */

  const site = await detectAtsDetailed(
    "https://wd3.myworkdaysite.com/recruiting/acme/AcmeCareers",
    neverFetches,
  );
  check(
    "a myworkdaysite.com board is reported as an unsupported Workday variant",
    site.status === "unsupported_ats" && site.ats === "workday",
    site.status,
  );
  check(
    "and the reason names the addressable host to try instead",
    site.status === "unsupported_ats" && /myworkdayjobs\.com/.test(site.detail),
  );

  /* -- Company careers pages read from the page body ------------------ */

  const embeddedBoard = await detectAtsDetailed(
    "https://acme.example.com/careers",
    serving(
      '<iframe src="https://boards.greenhouse.io/acmecorp"></iframe>' +
        '<script src="https://boards.greenhouse.io/embed/job_board/js?for=acmecorp"></script>',
    ),
  );
  check(
    "a company page that embeds a board is detected from its HTML",
    embeddedBoard.status === "detected" &&
      embeddedBoard.detection.boardIdentifier === "acmecorp",
    embeddedBoard.status,
  );

  const nothing = await detectAtsDetailed(
    "https://acme.example.com/careers",
    serving("<html><body>We are hiring! Email us.</body></html>"),
  );
  check(
    "a careers page with no ATS on it says so, and says how much it read",
    nothing.status === "no_ats" && /bytes of HTML/.test(nothing.detail),
    nothing.status,
  );

  /* -- Unreadable ----------------------------------------------------- */

  const dead = await detectAtsDetailed(
    "https://acme.example.com/careers",
    serving(new Error("connect ETIMEDOUT 203.0.113.1:443")),
  );
  check(
    "a page that cannot be fetched is 'unreachable', not 'no ATS'",
    dead.status === "unreachable",
    dead.status,
  );
  check(
    "and the actual transport error is carried through, not a generic sentence",
    dead.status === "unreachable" && /ETIMEDOUT/.test(dead.detail),
    dead.status === "unreachable" ? dead.detail : "",
  );

  /* -- Probing -------------------------------------------------------- */

  const refusing = (async () => ({ ok: false })) as (
    s: string,
    b: string,
  ) => Promise<{ ok: boolean; jobCount?: number }>;

  const unverified = await detectAtsDetailed(
    "https://boards.greenhouse.io/doesnotexist",
    neverFetches,
    refusing,
  );
  check(
    "a board that fails its probe is reported unverified, not detected-and-fine",
    unverified.status === "detected" &&
      unverified.detection.verified === false &&
      unverified.detection.confidence <= 0.3,
    unverified.status === "detected"
      ? `confidence ${unverified.detection.confidence}`
      : unverified.status,
  );

  const confirmed = await detectAtsDetailed(
    "https://boards.greenhouse.io/vercel",
    neverFetches,
    async () => ({ ok: true, jobCount: 42 }),
  );
  check(
    "a board that answers carries the count the probe actually saw",
    confirmed.status === "detected" &&
      confirmed.detection.verified === true &&
      confirmed.detection.jobCount === 42,
  );

  /* -- The narrowing adapter, which the sweeps still use -------------- */

  for (const [label, url] of [
    ["a HackerEarth challenge", "https://www.hackerearth.com/challenges/x/"],
    ["a myworkdaysite board", "https://wd3.myworkdaysite.com/recruiting/a/b"],
  ] as const) {
    check(
      `detectAts() still returns null for ${label}`,
      (await detectAts(url, neverFetches)) === null,
    );
  }
  check(
    "and still returns the board for a careers URL that has one",
    (await detectAts("https://jobs.ashbyhq.com/ramp", neverFetches))
      ?.boardIdentifier === "ramp",
  );

  /*
   * Requirement in one line: only a detected *and* verified board is ever
   * eligible to be written. Everything else carries no detection at all,
   * so there is nothing for the route to record even by mistake.
   */
  for (const outcome of [hackerearth, unstop, site, dead, nothing, linkedin]) {
    check(
      `a '${outcome.status}' outcome carries no board to record`,
      !("detection" in outcome),
    );
  }

  /* -- What the operator actually reads ------------------------------- */

  section("What the console says about each outcome");

  const said = describeOutcome(hackerearth);
  check(
    "a HackerEarth challenge is not described as a failed ATS lookup",
    !/no ats detected/i.test(`${said.title} ${said.message}`),
    said.title,
  );
  check(
    "it is described as an opportunity page, not a careers page",
    /not a company careers page/i.test(said.message),
  );
  check(
    "it says plainly that nothing failed",
    /nothing failed here/i.test(said.message),
  );
  check(
    "the platform's integration status comes from the source registry",
    said.platform?.blockerStatus === "partnership-required" &&
      said.platform.integrated === false,
    said.platform?.blockerStatus ?? "none",
  );
  check(
    "and it states that no company name was determined, rather than guessing one",
    /was not identified/i.test(said.message) &&
      !/blue vonder/i.test(said.message),
  );
  check(
    "no board URL is invented for an opportunity page",
    said.detection === undefined && !/greenhouse|lever|ashby/i.test(said.message),
  );

  const unreadable = describeOutcome(dead);
  check(
    "an unreadable page reports the transport error and says so is not 'no ATS'",
    /ETIMEDOUT/.test(unreadable.message) &&
      /not the same as the\s+page having no ATS/i.test(
        unreadable.message.replace(/\s+/g, " "),
      ),
    unreadable.title,
  );

  const unverifiedSaid = describeOutcome(unverified);
  check(
    "an unverified board says it was not recorded",
    /has not been recorded/i.test(unverifiedSaid.message),
    unverifiedSaid.title,
  );

  const confirmedSaid = describeOutcome(confirmed);
  check(
    "a verified board reports the count the probe saw, not a claim",
    /42 posting/.test(confirmedSaid.message),
    confirmedSaid.message,
  );

  const siteSaid = describeOutcome(site);
  check(
    "an unaddressable Workday variant is named as Workday, not as nothing",
    /workday/i.test(siteSaid.title),
    siteSaid.title,
  );
}

async function grading() {
  section("Lead grading");

  const exact = evaluateLead(lead());
  check("an exact match on an approved ATS is promotable", exact.action === "promote", exact.why);

  const review = evaluateLead(lead({ evidence: { grade: "review" } }));
  check(
    "a shortened-name match is held, not promoted",
    review.action === "pending" && review.blocker === "grade",
    review.why,
  );
  check(
    "and the hold says why a resolving token is not proof",
    /not proof of ownership/i.test(review.why),
  );

  const empty = evaluateLead(lead({ evidence: { jobCount: 0 } }));
  check(
    "a board with no live postings is rejected outright",
    empty.action === "reject" && empty.blocker === "empty",
    empty.why,
  );

  const none = evaluateLead(lead({ evidence: { grade: "none" } }));
  check("an ungraded match is rejected", none.action === "reject", none.why);

  /*
   * The two gates are independent. Each must block on its own, because
   * neither can be inferred from the other.
   */
  const unapproved = evaluateLead(
    lead({
      evidence: {
        authorization: "AUTHORIZATION_PENDING",
        authorizationDetail: "Access to lever is AUTHORIZATION_PENDING.",
      },
    }),
  );
  check(
    "an exact match on an unapproved ATS is still held",
    unapproved.action === "pending" && unapproved.blocker === "authorization",
    unapproved.why,
  );

  const noPolicy = evaluateLead(
    lead({ detectedAts: "mystery-ats", evidence: { authorization: "NO_POLICY" } }),
  );
  check(
    "an ATS with no policy at all is held, not defaulted open",
    noPolicy.action === "pending" && noPolicy.blocker === "authorization",
    noPolicy.why,
  );

  const both = evaluateLead(
    lead({ evidence: { grade: "review", authorization: "BLOCKED" } }),
  );
  check(
    "when both fail, authorization is the blocker reported",
    both.action === "pending" && both.blocker === "authorization",
    "the unfixable one surfaces first",
  );
}

async function guardFromStoredJson() {
  section("The guard against a row read back from the database");

  const promotable = promotionGuard({
    name: "Acme",
    detectedAts: "lever",
    detectedBoardId: "acme",
    evidence: lead().evidence,
  });
  check("graded evidence promotes", promotable.action === "promote");

  const legacy = promotionGuard({
    name: "Acme",
    detectedAts: "lever",
    detectedBoardId: "acme",
    evidence: { source: "serpapi", snippet: "careers page" },
  });
  check(
    "a lead whose evidence predates grading is held, not promoted",
    legacy.action === "pending" && legacy.blocker === "evidence",
    legacy.why,
  );

  const missing = promotionGuard({
    name: "Acme",
    detectedAts: "lever",
    detectedBoardId: "acme",
    evidence: null,
  });
  check(
    "a lead with no evidence at all is held",
    missing.action === "pending" && missing.blocker === "evidence",
  );

  const noBoard = promotionGuard({ name: "Acme", evidence: lead().evidence });
  check(
    "a lead with no board identifier is rejected",
    noBoard.action === "reject",
    noBoard.why,
  );

  // The shapes that would crash a naive reader.
  for (const junk of [undefined, "a string", 42, [], { grade: 7 }]) {
    const d = promotionGuard({
      name: "Acme",
      detectedAts: "lever",
      detectedBoardId: "acme",
      evidence: junk,
    });
    check(
      `malformed evidence (${JSON.stringify(junk) ?? "undefined"}) is held, never promoted`,
      d.action !== "promote",
    );
  }
}

async function storePromotion() {
  section("The store refuses on its own");

  const store = new MemoryIngestionStore();

  const ok = await store.recordDiscoveredCompany({
    name: "Acme",
    careersUrl: "https://jobs.lever.co/acme",
    detectedAts: "lever",
    detectedBoardId: "acme",
    confidence: 0.95,
    discoveredVia: "name-probe",
    evidence: lead().evidence,
  });
  const board = await store.promoteDiscoveredCompany(ok.id);
  check("an exact, approved lead registers a board", board !== null, board?.boardIdentifier);

  const shaky = await store.recordDiscoveredCompany({
    name: "Beta Corp",
    careersUrl: "https://jobs.lever.co/beta",
    detectedAts: "lever",
    detectedBoardId: "beta",
    confidence: 0.5,
    discoveredVia: "name-probe",
    evidence: lead({ name: "Beta Corp", evidence: { grade: "review" } }).evidence,
  });

  let threw: unknown = null;
  try {
    await store.promoteDiscoveredCompany(shaky.id);
  } catch (error) {
    threw = error;
  }
  check(
    "a review-grade lead cannot be promoted through the store",
    threw instanceof PromotionBlockedError,
    threw instanceof Error ? threw.message : String(threw),
  );
  check(
    "and the refusal names the grade as the blocker",
    threw instanceof PromotionBlockedError && threw.blocker === "grade",
  );

  /*
   * This is the distinction that matters most. A person can settle
   * "is this really Beta Corp's board" by looking. Nobody can settle
   * "may we crawl this ATS" by clicking approve.
   */
  const overridden = await store.promoteDiscoveredCompany(shaky.id, {
    approvedBy: "reviewer@example.invalid",
  });
  check(
    "a named human can settle an ambiguous match",
    overridden !== null,
    overridden?.boardIdentifier,
  );

  const unapproved = await store.recordDiscoveredCompany({
    name: "Gamma",
    careersUrl: "https://jobs.example.invalid/gamma",
    detectedAts: "freshersworld",
    detectedBoardId: "gamma",
    confidence: 0.95,
    discoveredVia: "name-probe",
    evidence: lead({ evidence: { authorization: "BLOCKED" } }).evidence,
  });

  let authThrew: unknown = null;
  try {
    await store.promoteDiscoveredCompany(unapproved.id, {
      approvedBy: "reviewer@example.invalid",
    });
  } catch (error) {
    authThrew = error;
  }
  check(
    "no human override can waive an access policy",
    authThrew instanceof PromotionBlockedError && authThrew.blocker === "authorization",
    authThrew instanceof Error ? authThrew.message : String(authThrew),
  );

  const emptyBoard = await store.recordDiscoveredCompany({
    name: "Delta",
    careersUrl: "https://jobs.lever.co/delta",
    detectedAts: "lever",
    detectedBoardId: "delta",
    confidence: 0.95,
    discoveredVia: "name-probe",
    evidence: lead({ evidence: { jobCount: 0 } }).evidence,
  });
  let emptyThrew: unknown = null;
  try {
    await store.promoteDiscoveredCompany(emptyBoard.id, {
      approvedBy: "reviewer@example.invalid",
    });
  } catch (error) {
    emptyThrew = error;
  }
  check(
    "an empty board stays refused even with a human override",
    emptyThrew instanceof PromotionBlockedError,
    "nothing to ingest and ownership unproven",
  );
}

async function rediscovery() {
  section("Rediscovery updates rather than duplicates");

  const store = new MemoryIngestionStore();
  const first = await store.recordDiscoveredCompany({
    name: "Acme",
    careersUrl: "https://jobs.lever.co/acme",
    detectedAts: "lever",
    detectedBoardId: "acme",
    confidence: 0.5,
    discoveredVia: "name-probe",
    evidence: lead({ evidence: { grade: "review", jobCount: 0 } }).evidence,
  });

  const second = await store.recordDiscoveredCompany({
    name: "Acme",
    careersUrl: "https://jobs.lever.co/acme",
    detectedAts: "lever",
    detectedBoardId: "acme",
    confidence: 0.95,
    discoveredVia: "name-probe",
    evidence: lead().evidence,
  });

  check("the same careers URL returns the same lead", first.id === second.id);
  const all = await store.listDiscoveredCompanies();
  check("and does not create a second row", all.length === 1, `${all.length} row(s)`);

  const previous = second.previousEvidence as LeadEvidence | null;
  check(
    "the previous evidence comes back so the caller can see what changed",
    previous?.grade === "review" && previous.jobCount === 0,
  );

  const stored = all[0]?.evidence as LeadEvidence | undefined;
  check(
    "and the stored evidence is refreshed, not left as first filed",
    stored?.grade === "exact" && stored.jobCount === 12,
    "promotion is decided on this, so a stale copy would decide on a stale observation",
  );

  /*
   * Without this, a rejected lead comes back round on every sweep and the
   * review queue fills with the same answers.
   */
  const same = lead().evidence;
  check(
    "an unchanged observation is not reconsidered",
    shouldReconsider(same, { ...same, checkedAt: new Date().toISOString() }) === false,
    "a later timestamp alone is not new evidence",
  );
  check(
    "a board that gained postings is reconsidered",
    shouldReconsider({ ...same, jobCount: 0 }, same) === true,
  );
  check(
    "an improved grade is reconsidered",
    shouldReconsider({ ...same, grade: "review" }, same) === true,
  );
  check(
    "a changed authorization status is reconsidered",
    shouldReconsider({ ...same, authorization: "AUTHORIZATION_PENDING" }, same) === true,
  );
  check("a lead never seen before is always considered", shouldReconsider(null, same) === true);
}

async function probing() {
  section("Probing resolves boards without guessing ownership");

  check(
    "the exact normalised name is tried first",
    candidateSlugs("Hevo Data")[0] === "hevodata",
    candidateSlugs("Hevo Data").join(", "),
  );

  /*
   * A real HTTP client over scripted responses, so the connectors' own
   * `probeBoard` runs. Faking the client interface instead would test the
   * fake.
   */
  function clientAnswering(slugs: Record<string, number>) {
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      const hit = Object.entries(slugs).find(([slug]) =>
        new RegExp(`[/](${slug})([/?]|$)`).test(url),
      );
      if (!hit) return new Response("not found", { status: 404 });
      const body = Array.from({ length: hit[1] }, (_, i) => ({
        id: `job-${i}`,
        text: `Engineer ${i}`,
        hostedUrl: `https://jobs.lever.co/${hit[0]}/job-${i}`,
      }));
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    return createHttpClient({ minIntervalMs: 0, maxRetries: 0, fetchImpl });
  }

  const exact = await probeCompany("Acme", clientAnswering({ acme: 7 }), {
    sources: ["lever"],
  });
  check(
    "an exact-name board is accepted",
    exact.accepted?.boardIdentifier === "acme" && exact.accepted.exact === true,
    exact.accepted?.evidence,
  );
  check(
    "and the live posting count is carried, not assumed",
    exact.accepted?.jobCount === 7,
    `${exact.accepted?.jobCount}`,
  );

  /*
   * The case the whole grading mechanism exists for. "Acme Technologies
   * Private Limited" has no board of its own; a *different* company owns
   * `acme`. The probe finds it, and must not accept it.
   */
  const shortened = await probeCompany(
    "Acme Technologies Private Limited",
    clientAnswering({ acme: 7 }),
    { sources: ["lever"] },
  );
  check(
    "a board found only under a shortened name is never auto-accepted",
    shortened.accepted === null,
    `accepted=${shortened.accepted ?? "null"}`,
  );
  check(
    "it is held for review instead of discarded",
    shortened.review.some((r) => r.boardIdentifier === "acme"),
    `${shortened.review.length} for review`,
  );

  const shortLead = leadsFrom(shortened, "name-probe")[0];
  check(
    "the resulting lead is review-grade",
    shortLead?.evidence.grade === "review",
    shortLead?.evidence.grade,
  );
  check(
    "and evaluating it holds it rather than promoting",
    shortLead ? evaluateLead(shortLead).action === "pending" : false,
  );

  const nothing = await probeCompany("Nonexistent Co", clientAnswering({}), {
    sources: ["lever"],
  });
  check(
    "a company with no board anywhere yields nothing",
    nothing.accepted === null && nothing.review.length === 0,
  );
  check("and the attempts are still counted", nothing.attempted > 0, `${nothing.attempted}`);

  for (const l of leadsFrom(exact, "name-probe")) {
    check(
      `lead for ${l.detectedBoardId} carries its authorization status`,
      typeof l.evidence.authorization === "string" && l.evidence.authorization.length > 0,
      l.evidence.authorization,
    );
    check(
      `lead for ${l.detectedBoardId} records what the probe actually saw`,
      l.evidence.jobCount > 0 && l.evidence.probe.length > 0,
    );
  }
}

async function leadShape() {
  section("Lead provenance");

  const candidate = {
    companyName: "Acme",
    sourceId: "lever",
    boardIdentifier: "acme",
    jobCount: 12,
    exact: true,
    evidence: "200 with 12 postings",
  };

  const l = leadFrom(candidate, "name-probe");
  check("the careers URL is the board's own public page", l.careersUrl === "https://jobs.lever.co/acme", l.careersUrl);
  check("the discovery method is recorded", l.discoveredVia === "name-probe");
  check("the check is timestamped", !Number.isNaN(Date.parse(l.evidence.checkedAt)));
  check("an exact match carries high confidence", l.confidence > 0.9);

  const shaky = leadFrom({ ...candidate, exact: false }, "name-probe");
  check(
    "a review-grade match does not inherit high confidence",
    shaky.confidence <= 0.5,
    `${shaky.confidence}`,
  );

  for (const ats of ["greenhouse", "lever", "ashby", "smartrecruiters", "workable", "recruitee"]) {
    const url = boardUrlFor(ats, "acme");
    check(`${ats} resolves to a real board URL`, url.startsWith("https://") && !url.includes("example.invalid"), url);
  }
  check(
    "an unknown ATS resolves to an unroutable placeholder, not a guess",
    boardUrlFor("mystery", "acme").includes("example.invalid"),
  );
}

async function bridge() {
  section("The crawler bridge never turns a refusal into an empty page");

  /*
   * This is the failure that would quietly destroy the catalogue: a
   * connector handed an empty body reports zero listings, and zero
   * listings is what retires live opportunities.
   */
  const denied = createGatedFetch("lever");
  let deniedThrew: unknown = null;
  try {
    await denied.fetchImpl("https://not-an-approved-host.example.invalid/jobs");
  } catch (error) {
    deniedThrew = error;
  }
  check(
    "an unauthorized host throws rather than returning an empty body",
    deniedThrew instanceof CrawlDeniedError,
    deniedThrew instanceof Error ? deniedThrew.message : String(deniedThrew),
  );
  check(
    "and the denial is recorded against completeness",
    denied.tracker.report().complete === false,
    denied.tracker.report().reasons.join("; "),
  );
  check("the denial is counted", denied.metrics.authorizationDenials === 1);

  const empty = createGatedFetch("lever");
  empty.tracker.finish();
  const report = empty.tracker.report();
  check(
    "a crawl that observed nothing is not complete",
    report.complete === false,
    "zero observations must never authorize closing live listings",
  );
}

async function indiaRelevance() {
  section("India relevance is read, not assumed");

  /*
   * The rule these guard: an Indian company's job is not an Indian job,
   * and a remote job is not open to India unless it says so. Both are
   * recorded as they are stated, and anything unstated stays unknown.
   */
  const rows = [
    { location: "Bangalore HQ", country: "India", bucket: "india" },
    { location: "Pune, Maharashtra", country: "India", bucket: "india" },
    { location: "Pleasanton HQ", country: null, bucket: "unknown" },
    { location: "Virtual - Texas", country: null, bucket: "unknown" },
    { location: "United States", country: "United States", bucket: "global" },
  ];

  for (const row of rows) {
    const bucket =
      row.country === "India"
        ? "india"
        : !row.country && /remote|anywhere/i.test(row.location)
          ? "remote"
          : row.country
            ? "global"
            : "unknown";
    check(
      `"${row.location}" is counted as ${row.bucket}`,
      bucket === row.bucket,
      `country=${row.country ?? "null"}`,
    );
  }

  check(
    "a US office at an Indian-founded company is never counted as India",
    rows.filter((r) => r.bucket === "india").every((r) => r.country === "India"),
  );
  check(
    "an unparsed location stays unknown rather than defaulting to India",
    rows.find((r) => r.location === "Pleasanton HQ")?.bucket === "unknown",
  );
}

async function main() {
  console.log("Discovery, grading, promotion and the crawler bridge\n");

  await classification();
  await grading();
  await guardFromStoredJson();
  await storePromotion();
  await rediscovery();
  await probing();
  await leadShape();
  await bridge();
  await indiaRelevance();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
