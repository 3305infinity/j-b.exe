/**
 * GitHub-hosted opportunity lists: schema, rejection, dedupe and licence.
 *
 *     npm run verify:github
 *
 * Three repositories were inspected; two are read and one is not. The
 * tests mirror that split, because the third being absent is a decision
 * that can regress just as easily as a parser can.
 *
 * Fixtures are the real shapes, copied from the live files rather than
 * invented — including the two that cost the most to find: `date_posted`
 * is epoch **seconds**, and a trailing US state code is not a country.
 */
import "dotenv/config";

import { SOURCE_BLOCKERS } from "../src/lib/sources/blockers";
import { SOURCE_CATALOG, SOURCE_META } from "../src/lib/sources/catalog";
import { resolveCountry } from "../src/server/ingestion/country";
import {
  buildIndex,
  findDuplicate,
  normalizeUrl,
  type DedupeCandidate,
} from "../src/server/ingestion/dedupe";
import {
  cleanApplicationUrl,
  parseFeed,
  rejectionReason,
  simplifyInternshipsConnector,
  simplifyNewGradConnector,
  SIMPLIFY_FEEDS,
  toJob,
} from "../src/server/ingestion/connectors/github-jobs";
import {
  cellApplyUrl,
  cellText,
  externalIdFor,
  JSON_FEEDS,
  MARKDOWN_FEEDS,
  parseFiles,
  parseRecords,
  parseTables,
  stripDecoration,
} from "../src/server/ingestion/connectors/github-lists";
import {
  classifyCategory,
  classifyType,
  isValidationFailure,
  normalize,
  type NormalizedJob,
} from "../src/server/ingestion/normalize";
import { createHttpClient } from "../src/server/ingestion/http";
import { repairMojibake } from "../src/server/ingestion/text";
import { getConnector } from "../src/server/ingestion/registry";
import type { HttpClient, RawJob } from "../src/server/ingestion/types";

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

/** Normalise, failing loudly rather than threading a union through every test. */
function norm(
  job: RawJob,
  defaultType: "INTERNSHIP" | "FULL_TIME",
): NormalizedJob {
  const result = normalize(job, { defaultType });
  if (isValidationFailure(result)) {
    throw new Error(`fixture failed validation: ${result.reason}`);
  }
  return result;
}

const INTERN = SIMPLIFY_FEEDS.simplifyinternships!;
const NEWGRAD = SIMPLIFY_FEEDS.simplifynewgrad!;

/** A record in the exact shape the live internships file publishes. */
function listing(over: Record<string, unknown> = {}) {
  return {
    source: "Simplify",
    category: "Software",
    company_name: "Lumentum",
    id: "03c99f54-2456-40e5-9542-860a3d2f1c60",
    title: "Process Software Automation Co-op/Intern",
    active: true,
    terms: ["Summer 2027"],
    date_updated: 1776780721,
    date_posted: 1776780681,
    url: "https://lumentum.wd5.myworkdayjobs.com/LITE/job/Ottawa/Process-Automation_2026516",
    locations: ["Ottawa, ON, Canada"],
    company_url: "https://simplify.jobs/c/Lumentum",
    is_visible: true,
    sponsorship: "Other",
    degrees: ["Bachelor's"],
    ...over,
  };
}

/* ------------------------------------------------------------------ */

function schema() {
  section("Each repository's actual schema");

  const job = toJob(listing(), INTERN)!;
  check( "a well-formed internship record parses",!!job);
  check( "the list's id becomes externalId",job.externalId === "03c99f54-2456-40e5-9542-860a3d2f1c60", job?.externalId);
  check( "the title is preserved verbatim",job.title === "Process Software Automation Co-op/Intern");
  check( "the company name is preserved",job.companyName === "Lumentum");
  check(
    "the employer's own URL is the application URL",
    job.applicationUrl === "https://lumentum.wd5.myworkdayjobs.com/LITE/job/Ottawa/Process-Automation_2026516",
  );
  check( "externalUrl carries the same link, as the contract allows",job.externalUrl === job.applicationUrl);

  /*
   * The bug this exists for: epoch seconds read as milliseconds land in
   * January 1970, which the date guard rejects, so the posting date did
   * not come out wrong — it silently vanished.
   */
  check( "a posted date survives",job.postedAt !== undefined, job.postedAt);
  check(
    "epoch seconds are read as seconds, not milliseconds",
    job.postedAt?.startsWith("2026-") === true,
    job.postedAt,
  );

  const newgrad = toJob(listing({ terms: undefined, category: "AI/ML/Data" }), NEWGRAD)!;
  check( "the new-grad schema parses without the internships-only `terms` field",!!newgrad);
  check(
    "and no term is claimed when the file carries none",
    newgrad.descriptionText?.includes("Term:") === false,
  );

  check(
    "the internships file's term is carried into the description",
    job.descriptionText?.includes("Summer 2027") === true,
  );
  check(
    "every listing credits the list that carried it",
    job.descriptionText?.includes("Pitt Computer Science Club") === true,
  );

  // Nothing invented.
  check( "no salary is invented",job.salary === undefined);
  check( "no deadline is invented",job.deadline === undefined);
  check( "no skills are invented",job.skills === undefined);
  check( "no working arrangement is asserted",job.workMode === undefined);
}

function optionalFields() {
  section("Missing optional fields");

  const bare = toJob(
    listing({
      terms: undefined,
      degrees: undefined,
      locations: undefined,
      sponsorship: undefined,
      category: undefined,
      date_posted: undefined,
      company_url: undefined,
    }),
    INTERN,
  );
  check( "a record stripped to its required fields still parses",bare !== null);
  check( "an absent location stays absent",bare?.location === undefined);
  check( "an absent posted date stays absent",bare?.postedAt === undefined);
  check( "an absent category stays absent",bare?.department === undefined);

  const empty = toJob(listing({ locations: [], degrees: [], terms: [] }), INTERN);
  check( "empty arrays do not become empty strings",empty?.location === undefined);

  const multi = toJob(listing({ locations: ["NYC", "Seattle, WA", "Austin, TX"] }), INTERN)!;
  check( "the first published location is the listing's location",multi.location === "NYC", multi.location);
  check(
    "and the others are kept in the description rather than dropped",
    multi.descriptionText?.includes("Seattle, WA") === true,
  );

  const placeholder = toJob(listing({ sponsorship: "Other" }), INTERN)!;
  check(
    "the \"Other\" sponsorship placeholder is not quoted as a statement",
    placeholder.descriptionText?.includes("Sponsorship") === false,
  );
  const stated = toJob(listing({ sponsorship: "U.S. Citizenship is Required" }), INTERN)!;
  check(
    "a real sponsorship statement is carried through as the list's words",
    stated.descriptionText?.includes("U.S. Citizenship is Required") === true,
  );
}

function urls() {
  section("Application URLs");

  check( "a missing URL is rejected",cleanApplicationUrl(undefined) === null);
  check( "an empty URL is rejected",cleanApplicationUrl("") === null);
  check( "free text is rejected",cleanApplicationUrl("not a url") === null);
  check( "a relative path is rejected",cleanApplicationUrl("/careers/123") === null);
  check( "a javascript: URL is rejected",cleanApplicationUrl("javascript:alert(1)") === null);
  check( "a non-http scheme is rejected",cleanApplicationUrl("ftp://example.com/x") === null);
  check( "a hostname with no dot is rejected",cleanApplicationUrl("http://localhost/x") === null);

  check(
    "utm_source is stripped while gh_jid — which is the job id — is kept",
    cleanApplicationUrl("https://boards.greenhouse.io/acme/jobs/123?utm_source=Simplify&gh_jid=123") ===
      "https://boards.greenhouse.io/acme/jobs/123?gh_jid=123",
  );
  check(
    "click trackers are stripped and the Workday opportunity id is kept",
    cleanApplicationUrl("https://x.wd5.myworkdayjobs.com/j?fbclid=a&gclid=b&opportunityId=99") ===
      "https://x.wd5.myworkdayjobs.com/j?opportunityId=99",
  );
  check(
    "`ref` is kept — it credits the list rather than tracking the click",
    cleanApplicationUrl("https://acme.com/j?ref=Simplify") === "https://acme.com/j?ref=Simplify",
  );
  check(
    "parameters that change what the employer serves are left alone",
    cleanApplicationUrl("https://acme.com/j?lang=en&icims=1&token=abc&needsRedirect=false") ===
      "https://acme.com/j?lang=en&icims=1&token=abc&needsRedirect=false",
  );
}

function closedListings() {
  section("Closed and hidden listings");

  check( "an inactive record is rejected",rejectionReason(listing({ active: false })) === "marked inactive by the list");
  check( "a hidden record is rejected",rejectionReason(listing({ is_visible: false })) === "hidden by the list");
  check( "an open, visible record is accepted",rejectionReason(listing()) === null);

  // `active` is a boolean flag; anything else is not a statement that it is open.
  check( "a missing `active` flag is not read as open",rejectionReason(listing({ active: undefined })) !== null);
  check( "the string \"true\" is not read as open",rejectionReason(listing({ active: "true" })) !== null);

  check( "a blank title is rejected",rejectionReason(listing({ title: "  " })) === "no title");
  check( "a missing company is rejected",rejectionReason(listing({ company_name: undefined })) === "no company name");
  check( "an unusable URL is rejected",rejectionReason(listing({ url: "nonsense" })) === "no usable application URL");
  check( "a record with no id is rejected",rejectionReason(listing({ id: undefined })) === "no id");

  const result = parseFeed(
    [listing({ id: "a" }), listing({ id: "b", active: false }), listing({ id: "c", is_visible: false })],
    INTERN,
    100,
  );
  check( "only the open, visible record is returned",result.jobs.length === 1, `${result.jobs.length} job(s)`);
  check(
    "and the closed ones are reported rather than dropped in silence",
    result.warnings.some((w) => w.includes("marked inactive")),
  );
}

function upstreamFailures() {
  section("Upstream failures never look like an empty success");

  let threw = "";
  try {
    parseFeed([], INTERN, 100);
  } catch (e) {
    threw = (e as Error).message;
  }
  check( "an empty array throws",threw.includes("empty list"), threw);

  threw = "";
  try {
    parseFeed({ listings: [] } as unknown, INTERN, 100);
  } catch (e) {
    threw = (e as Error).message;
  }
  check( "a changed top-level shape throws",threw.includes("shape has changed"), threw);

  threw = "";
  try {
    parseFeed(null as unknown, INTERN, 100);
  } catch (e) {
    threw = (e as Error).message;
  }
  check( "null throws rather than returning nothing",threw.length > 0);

  threw = "";
  try {
    parseFeed([listing({ active: false }), listing({ id: "z", active: false })], INTERN, 100);
  } catch (e) {
    threw = (e as Error).message;
  }
  check(
    "a file where everything is closed throws rather than retiring the source",
    threw.includes("none were open"),
    threw,
  );
}

function repeatedIngestion() {
  section("Repeated ingestion is idempotent");

  const feed = [listing({ id: "b" }), listing({ id: "a" }), listing({ id: "c" })];
  const first = parseFeed(feed, INTERN, 100);
  const second = parseFeed([...feed].reverse(), INTERN, 100);

  check(
    "a reordered file yields the same jobs in the same order",
    JSON.stringify(first.jobs.map((j) => j.externalId)) ===
      JSON.stringify(second.jobs.map((j) => j.externalId)),
    first.jobs.map((j) => j.externalId).join(","),
  );

  const capped = parseFeed(feed, INTERN, 2);
  const cappedAgain = parseFeed([...feed].reverse(), INTERN, 2);
  check(
    "a capped run reads the same subset each time, so nothing churns",
    JSON.stringify(capped.jobs.map((j) => j.externalId)) ===
      JSON.stringify(cappedAgain.jobs.map((j) => j.externalId)),
    capped.jobs.map((j) => j.externalId).join(","),
  );
  check(
    "and a capped run says so, so the rest are not judged missing",
    capped.warnings.some((w) => w.includes("not treated as closed")),
  );

  const dupes = parseFeed([listing({ id: "a" }), listing({ id: "a" })], INTERN, 100);
  check( "a repeated id within one file is collapsed",dupes.jobs.length === 1);
  check(
    "and the repeat is reported",
    dupes.warnings.some((w) => w.includes("repeated an id")),
  );
}

function classification() {
  section("Category and type");

  const intern = toJob(listing({ title: "Software Engineer Intern" }), INTERN)!;
  check(
    "an internship from the internships list is an INTERNSHIP",
    classifyType(intern, SOURCE_META.simplifyinternships!.defaultOpportunityType) === "INTERNSHIP",
  );

  const grad = toJob(listing({ title: "Software Engineer, University Graduate" }), NEWGRAD)!;
  check(
    "a new-grad role is FULL_TIME, not an internship",
    classifyType(grad, SOURCE_META.simplifynewgrad!.defaultOpportunityType) === "FULL_TIME",
  );

  /*
   * The list's scope does not override the posting's own title. A new-grad
   * file that carries an internship still yields an internship.
   */
  const strayIntern = toJob(listing({ title: "Research Intern, Summer" }), NEWGRAD)!;
  check(
    "an internship listed in the new-grad file is still an internship",
    classifyType(strayIntern, SOURCE_META.simplifynewgrad!.defaultOpportunityType) === "INTERNSHIP",
  );

  check( "an engineering title maps to ENGINEERING",classifyCategory(toJob(listing({ title: "Software Engineer Intern" }), INTERN)!) === "ENGINEERING");
  check( "a data title maps to DATA",classifyCategory(toJob(listing({ title: "Data Scientist Intern" }), INTERN)!) === "DATA");
  check( "a product title maps to PRODUCT",classifyCategory(toJob(listing({ title: "Product Manager Intern" }), INTERN)!) === "PRODUCT");
}

function countries() {
  section("A trailing US state code is not a country");

  /*
   * These feeds are overwhelmingly "City, ST". Before this was fixed,
   * every "San Francisco, CA" in the catalogue was filed under Canada and
   * "Indianapolis, IN" would have been filed under India — which would
   * have put US listings straight into an India-first product's India
   * bucket.
   */
  check( "Indianapolis, IN is the United States",resolveCountry("Indianapolis, IN") === "United States");
  check( "San Francisco, CA is the United States",resolveCountry("San Francisco, CA") === "United States");
  check( "Foster City, CA is the United States, with no city match to help",resolveCountry("Foster City, CA") === "United States");
  check( "Chicago, IL is not Israel",resolveCountry("Chicago, IL") === "United States");
  check( "Denver, CO is not Colombia",resolveCountry("Denver, CO") === "United States");
  check( "a bare state name resolves to nothing",resolveCountry("Indiana") === null);

  // And the genuine country codes still work.
  check( "bengaluru, in is still India",resolveCountry("bengaluru, in") === "India");
  check( "a lowercase country code with no city match is still honoured",resolveCountry("coimbatore, in") === "India");
  check( "and so is one the city table cannot match",resolveCountry("hosur road bangalore, in") === "India");
  check( "a three-part Indian address is India",resolveCountry("Bengaluru, Karnataka, IN") === "India");
  check( "Toronto, ca is still Canada",resolveCountry("Toronto, ca") === "Canada");
  check( "and so is a three-part Canadian address",resolveCountry("Vancouver, BC, ca") === "Canada");
  check( "Jakarta, id is still Indonesia",resolveCountry("Jakarta, id") === "Indonesia");
  check( "Dresden, SN, de is still Germany",resolveCountry("Dresden, SN, de") === "Germany");
  check( "a spelled-out country still wins outright",resolveCountry("Bengaluru, India") === "India");

  const job = toJob(listing({ locations: ["Indianapolis, IN"] }), INTERN)!;
  const normalized = norm(job, "INTERNSHIP");
  check( "and it holds through normalisation",normalized.country === "United States", String(normalized.country));
}

function duplicates() {
  section("Overlap with the ATS connectors")

  const atsJob: RawJob = {
    externalId: "gh-123",
    externalUrl: "https://boards.greenhouse.io/acme/jobs/123",
    applicationUrl: "https://boards.greenhouse.io/acme/jobs/123",
    title: "Software Engineer Intern",
    companyName: "Acme",
    descriptionText: "A long, rich description straight from the employer's own board.",
    raw: {},
  };
  const existing = norm(atsJob, "INTERNSHIP");

  const candidate: DedupeCandidate = {
    opportunityId: "opp-1",
    title: existing.title,
    companySlug: existing.companySlug,
    applicationUrl: existing.applicationUrl,
    slug: existing.slug,
    location: existing.location,
    refs: [{ sourceId: "greenhouse", externalId: "gh-123" }],
  };
  const index = buildIndex([candidate]);

  // The same posting, as the GitHub list carries it: same employer URL,
  // different id, and a thinner description.
  const listJob = toJob(
    listing({
      id: "uuid-from-the-list",
      title: "Software Engineer Intern",
      company_name: "Acme",
      url: "https://boards.greenhouse.io/acme/jobs/123?utm_source=Simplify",
    }),
    INTERN,
  )!;
  const incoming = norm(listJob, "INTERNSHIP");

  const match = findDuplicate(incoming, index, undefined, {
    sourceId: "simplifyinternships",
  });
  check(
    "a list entry pointing at a board we already read is recognised as the same job",
    match?.opportunityId === "opp-1",
    match ? `matched on ${match.reason}` : "no match",
  );
  check(
    "because the tracking parameter was stripped before matching",
    incoming.applicationUrl === "https://boards.greenhouse.io/acme/jobs/123",
    incoming.applicationUrl,
  );

  /*
   * Two Greenhouse postings on one fixed apply path, told apart only by
   * `gh_jid`. The dedupe key used to discard that parameter as tracking,
   * which merged them — and at the scale this runs at, took 848 distinct
   * Databricks vacancies down to one listing.
   */
  const a = normalizeUrl("https://cclim.cclgroup.com/q/current-openings/posting/?gh_jid=4247094009");
  const b = normalizeUrl("https://cclim.cclgroup.com/q/current-openings/posting/?gh_jid=4223796009");
  check("two postings told apart only by gh_jid do not share a dedupe key", a !== b, `${a} vs ${b}`);
  check(
    "the same posting still matches itself",
    normalizeUrl("https://x.com/j?gh_jid=5") === normalizeUrl("https://x.com/j/?gh_jid=5#apply"),
  );
  check(
    "genuine tracking parameters are still ignored when matching",
    normalizeUrl("https://x.com/j?gh_jid=5&utm_source=a&gh_src=b") ===
      normalizeUrl("https://x.com/j?gh_jid=5"),
  );

  const unrelated = norm(
    toJob(
      listing({
        id: "x",
        title: "Hardware Intern",
        company_name: "Globex",
        url: "https://globex.com/jobs/7",
      }),
      INTERN,
    )!,
    "INTERNSHIP",
  );
  check(
    "an unrelated listing is not merged into it",
    findDuplicate(unrelated, index, undefined, {
      sourceId: "simplifyinternships",
    }) === null,
  );
}

function registration() {
  section("Registration and source metadata");

  for (const id of ["simplifyinternships", "simplifynewgrad", "internshiptracker"]) {
    check( `${id} is in the catalog`,SOURCE_CATALOG.some((s) => s.id === id));
    check( `${id} has a connector`,getConnector(id) !== undefined);
  }

  check(
    "the internships connector carries its own metadata",
    simplifyInternshipsConnector.meta.id === "simplifyinternships",
  );
  check(
    "the new-grad connector carries its own metadata",
    simplifyNewGradConnector.meta.id === "simplifynewgrad",
  );
  check(
    "the two repositories are independently identifiable sources",
    simplifyInternshipsConnector.meta.id !== simplifyNewGradConnector.meta.id,
  );

  check( "the internships board validates",simplifyInternshipsConnector.validateBoard("summer2027").ok);
  check( "the other list's board does not",!simplifyInternshipsConnector.validateBoard("newgrad").ok);
  check( "the new-grad board validates",simplifyNewGradConnector.validateBoard("newgrad").ok);
  check( "an empty board is refused",!simplifyNewGradConnector.validateBoard("").ok);

  check(
    "the internships list defaults to INTERNSHIP",
    SOURCE_META.simplifyinternships!.defaultOpportunityType === "INTERNSHIP",
  );
  check(
    "the new-grad list defaults to FULL_TIME",
    SOURCE_META.simplifynewgrad!.defaultOpportunityType === "FULL_TIME",
  );
  check(
    "an implemented source is not marked as a placeholder",
    SOURCE_META.simplifyinternships!.kind !== "PLACEHOLDER",
  );
}

async function licence() {
  section("The repository that may not be read");

  const meta = SOURCE_META.internshiptracker!;
  check( "the tracker is registered but not implemented",meta.kind === "PLACEHOLDER");
  check( "and it is not enabled",meta.enabledByDefault === false);
  check(
    "its licence is quoted as the access requirement, not paraphrased",
    (meta.accessRequirement ?? "").includes("No license is granted"),
  );

  const blocker = SOURCE_BLOCKERS.internshiptracker;
  check( "it has a blocker entry explaining why",blocker !== undefined);
  check( "recorded as needing permission, not as broken",blocker?.status === "partnership-required", blocker?.status);
  check( "and is not claimed to be implemented",blocker?.implemented === false);
  check(
    "with a compliant route to the same opportunities",
    (blocker?.alternativeRoute ?? "").length > 0,
  );

  // The decisive test: the connector must refuse to fetch.
  const connector = getConnector("internshiptracker")!;
  check( "no board on it validates",!connector.validateBoard("listings").ok);

  let threw = "";
  try {
    await connector.fetchJobs({
      board: { boardIdentifier: "listings" },
      http: {} as HttpClient,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      limit: 10,
    });
  } catch (e) {
    threw = (e as Error).message;
  }
  check( "and fetching throws rather than returning an empty list",threw.length > 0, threw.slice(0, 80));

  // Nothing anywhere should be pointed at their data file.
  const sources = [
    JSON.stringify(SOURCE_META.internshiptracker),
    JSON.stringify(SOURCE_BLOCKERS.internshiptracker),
  ].join(" ");
  check(
    "and no raw data URL for it is wired into the catalog",
    !sources.includes("raw.githubusercontent.com/Sarthzk"),
  );
}

/* -------------------------------------------------------------------------- */
/*  The lists that publish Markdown instead of JSON                           */
/* -------------------------------------------------------------------------- */

/** A speedyapply row, copied from NEW_GRAD_INTL.md rather than invented. */
const SPEEDY_FIXTURE = [
  "## Software Engineering",
  "",
  "| Company | Position | Location | Posting | Age |",
  "| --- | --- | --- | --- | --- |",
  '| <a href="https://www.google.com"><strong>Google</strong></a> | Software Engineer - PhD - Early Career - 2027 | Bengaluru, India | <a href="https://www.google.com/about/careers/applications/jobs/results/123199446065259206"><img src="https://i.imgur.com/JpkfjIq.png" alt="Apply" width="70"/></a> | 5d |',
  '| <a href="https://www.stripe.com"><strong>Stripe</strong></a> | Backend Engineer | Dublin, Ireland | <a href="https://stripe.com/jobs/listing/backend/1234"><img src="https://i.imgur.com/JpkfjIq.png" alt="Apply" width="70"/></a> | 2d |',
].join("\n");

/** A lampzi row, likewise copied: emoji marker, two links, employer first. */
const LAMPZI_FIXTURE = [
  "| Company | Role | Location | Pay | Posted | Links |",
  "| --- | --- | --- | --- | --- | --- |",
  "| **Wipro** | DEVELOPER L2 | Chennai |  | 1d | **[Apply](https://careers.wipro.com/job/Chennai-DEVELOPER-L2-IND-600119/1380884955/)**&nbsp;·&nbsp;[Save](https://lampzi.com/jobs/wipro/developer-l2-vjpuhr?utm_source=github) |",
  "| 🔥 **PhonePe** | Site Reliability Engineer | Bengaluru |  | 3d | **[Apply](https://jobs.smartrecruiters.com/PHONEPELIMITED/1000000000008916)**&nbsp;·&nbsp;[Save](https://lampzi.com/jobs/phonepe/sre) |",
].join("\n");

function markdownCells() {
  section("Reading a rendered table");

  check(
    "HTML markup is reduced to its text",
    cellText('<a href="https://x.com"><strong>Google</strong></a>') === "Google",
    cellText('<a href="https://x.com"><strong>Google</strong></a>'),
  );
  check(
    "Markdown emphasis is reduced to its text",
    cellText("**Wipro**") === "Wipro",
  );
  check(
    "an image button leaves no caption behind",
    cellText('<a href="https://x.com/j/1"><img src="i.png" alt="Apply"/></a>') === "",
    `"${cellText('<a href="https://x.com/j/1"><img src="i.png" alt="Apply"/></a>')}"`,
  );
  check(
    "entities become the characters they stand for",
    cellText("Research&nbsp;&amp;&nbsp;Development") === "Research & Development",
  );

  check(
    "an editorial emoji is not part of the company's name",
    stripDecoration(cellText("🔥 **PhonePe**")) === "PhonePe",
    stripDecoration(cellText("🔥 **PhonePe**")),
  );
  check(
    "a name that is only symbols is left alone rather than emptied",
    stripDecoration("***") === "***",
  );
  check(
    "a legitimate trailing bracket survives",
    stripDecoration("Acme (India)") === "Acme (India)",
    stripDecoration("Acme (India)"),
  );

  /*
   * The decisive one for this connector. Both lists put their own
   * "save on our site" link in the same cell as the employer's, and
   * storing theirs would make the apply button lead to a third party.
   */
  const cell =
    "**[Apply](https://careers.wipro.com/job/x/1)**&nbsp;·&nbsp;[Save](https://lampzi.com/jobs/wipro/x)";
  check(
    "the employer's link is taken and the list's own is not",
    cellApplyUrl(cell, ["lampzi.com"]) === "https://careers.wipro.com/job/x/1",
    cellApplyUrl(cell, ["lampzi.com"]) ?? "null",
  );
  check(
    "a cell with only the list's own link yields nothing",
    cellApplyUrl("[Save](https://lampzi.com/jobs/x)", ["lampzi.com"]) === null,
  );
  check(
    "a subdomain of the list's own host is excluded too",
    cellApplyUrl("[Save](https://go.lampzi.com/x)", ["lampzi.com"]) === null,
  );
}

function markdownParsing() {
  section("Finding the table, and only the right table");

  const speedy = MARKDOWN_FEEDS.speedyapply!;
  const lampzi = MARKDOWN_FEEDS.lampzi!;

  const s = parseTables(SPEEDY_FIXTURE, speedy);
  check("the speedyapply header is located by name", s.headersFound === 1);
  check("both of its data rows are read", s.rows.length === 2, String(s.rows.length));
  check("the separator row is not a listing", !s.rows.some((r) => /^-+$/.test(r.company)));
  check(
    "the employer's posting is the apply URL, not the company's home page",
    s.rows[0]?.apply ===
      "https://www.google.com/about/careers/applications/jobs/results/123199446065259206",
    s.rows[0]?.apply ?? "none",
  );
  check("the relative age is captured as stated", s.rows[0]?.age === "5d");

  const l = parseTables(LAMPZI_FIXTURE, lampzi);
  check("the lampzi header is located despite different column names", l.headersFound === 1);
  check("its rows are read", l.rows.length === 2, String(l.rows.length));
  check("and its emoji marker is off the company name", l.rows[1]?.company === "PhonePe", l.rows[1]?.company ?? "none");

  /*
   * Columns are read by name, so a reordered table must still parse. The
   * whole reason the parser maps headers instead of counting positions.
   */
  const reordered = [
    "| Location | Company | Age | Position | Posting |",
    "| --- | --- | --- | --- | --- |",
    '| Pune, India | <strong>Acme</strong> | 1d | SDE | <a href="https://acme.com/jobs/9">x</a> |',
  ].join("\n");
  const r = parseTables(reordered, speedy);
  check("a reordered table is read by column name", r.rows.length === 1);
  check("  and the right cell lands in the right field", r.rows[0]?.company === "Acme" && r.rows[0]?.location === "Pune, India", `${r.rows[0]?.company}/${r.rows[0]?.location}`);

  const noTable = parseTables("# Just a readme\n\nNo tables here.\n", speedy);
  check("a file with no table yields no header and no rows", noTable.headersFound === 0 && noTable.rows.length === 0);
}

function markdownScope() {
  section("Only the rows that state India");

  const speedy = MARKDOWN_FEEDS.speedyapply!;
  const result = parseFiles(
    [{ path: "NEW_GRAD_INTL.md", markdown: SPEEDY_FIXTURE, employmentType: "Full-time" }],
    speedy,
    Number.MAX_SAFE_INTEGER,
  );

  check("the Bengaluru row is kept", result.jobs.length === 1, String(result.jobs.length));
  check("  and it is the Google one", result.jobs[0]?.companyName === "Google");
  check("the Dublin row is not", !result.jobs.some((j) => j.companyName === "Stripe"));
  check(
    "the skipped row is reported as out of scope, not as rejected data",
    result.warnings.some((w) => w.includes("outside this source's scope")),
  );

  /*
   * A posting date is never derived from "5d". The list's count is its
   * own estimate, and an ISO date would present it as the employer's
   * statement. It belongs in the text, where it is attributed.
   */
  check("no posting date is invented from the relative age", result.jobs[0]?.postedAt === undefined);
  check(
    "  and the age is recorded as the list's own count",
    (result.jobs[0]?.descriptionText ?? "").includes("by the list's own count"),
  );
  check(
    "every listing credits the list it came from",
    (result.jobs[0]?.descriptionText ?? "").includes("github.com/speedyapply"),
  );

  // Per-file employment type: the same feed publishes both kinds.
  const asIntern = parseFiles(
    [{ path: "INTERN_INTL.md", markdown: SPEEDY_FIXTURE, employmentType: "Internship" }],
    speedy,
    Number.MAX_SAFE_INTEGER,
  );
  check(
    "the internships file types its rows as internships",
    asIntern.jobs[0]?.employmentType === "Internship",
    asIntern.jobs[0]?.employmentType ?? "none",
  );
}

function markdownFailures() {
  section("Failing loudly rather than emptying the source");

  const speedy = MARKDOWN_FEEDS.speedyapply!;

  /*
   * The failure that matters. An empty success here would let the
   * close-missing pass retire every listing this source owns, so a
   * layout change must throw.
   */
  let threwOnLayout = false;
  try {
    parseFiles(
      [{ path: "NEW_GRAD_INTL.md", markdown: "# moved\n", employmentType: "Full-time" }],
      speedy,
      Number.MAX_SAFE_INTEGER,
    );
  } catch {
    threwOnLayout = true;
  }
  check("a file whose layout changed throws instead of returning nothing", threwOnLayout);

  let threwOnNoIndia = false;
  try {
    parseFiles(
      [
        {
          path: "NEW_GRAD_INTL.md",
          markdown: [
            "| Company | Position | Location | Posting | Age |",
            "| --- | --- | --- | --- | --- |",
            '| <strong>Stripe</strong> | SDE | Dublin, Ireland | <a href="https://stripe.com/j/1">x</a> | 2d |',
          ].join("\n"),
          employmentType: "Full-time",
        },
      ],
      speedy,
      Number.MAX_SAFE_INTEGER,
    );
  } catch {
    threwOnNoIndia = true;
  }
  check("a run that finds no India rows throws rather than retiring the source", threwOnNoIndia);

  const capped = parseFiles(
    [{ path: "NEW_GRAD_INTL.md", markdown: SPEEDY_FIXTURE, employmentType: "Full-time" }],
    speedy,
    1,
  );
  check("the per-run cap is honoured", capped.jobs.length === 1);
}

function markdownIdentity() {
  section("Identity: what makes two links the same posting");

  const base = externalIdFor("https://careers.wipro.com/job/Chennai-DEV/1380884955/");
  check(
    "the id is the host and path, lower-cased and without a trailing slash",
    base === "careers.wipro.com/job/chennai-dev/1380884955",
    base,
  );
  check(
    "the same posting linked with a tracking query keeps one id",
    externalIdFor("https://careers.wipro.com/job/Chennai-DEV/1380884955/?src=github") === base,
  );
  check(
    "www is not a different posting",
    externalIdFor("https://www.careers.wipro.com/job/Chennai-DEV/1380884955") === base,
  );
  check(
    "two different postings do not collide",
    externalIdFor("https://careers.wipro.com/job/a/1") !==
      externalIdFor("https://careers.wipro.com/job/a/2"),
  );

  /*
   * The regression this rule exists for. Measured on the live lists:
   * eleven Stripe jobs, three Jump Trading jobs and every PyjamaHR role
   * shared one path and differed only in the query, so a path-only id
   * stored the first and discarded the rest as duplicates.
   */
  check(
    "a job id carried in the query makes two postings, not one",
    externalIdFor("https://stripe.com/jobs/search?gh_jid=8130876") !==
      externalIdFor("https://stripe.com/jobs/search?gh_jid=8202299"),
  );
  check(
    "PyjamaHR roles, whose identity is entirely in the query, stay distinct",
    externalIdFor("https://app.pyjamahr.com/careers?company=A&job_id=444396") !==
      externalIdFor("https://app.pyjamahr.com/careers?company=A&job_id=444397"),
  );
  check(
    "a job id carried in the fragment makes two postings, not one",
    externalIdFor("https://careers.oracle.com/jobs/#en/sites/jobsearch/job/353648") !==
      externalIdFor("https://careers.oracle.com/jobs/#en/sites/jobsearch/job/353649"),
  );
  check(
    "the same parameters in a different order are one identity",
    externalIdFor("https://x.com/j?b=2&a=1") === externalIdFor("https://x.com/j?a=1&b=2"),
  );
  check(
    "a referral credit beside a real job id does not split the posting",
    externalIdFor("https://boards.greenhouse.io/a/jobs/7?gh_jid=7&gh_src=abc") ===
      externalIdFor("https://boards.greenhouse.io/a/jobs/7?gh_jid=7"),
  );

  /*
   * The stored application URL keeps its query even though the id drops
   * it — `gh_jid` and `opportunityId` are load-bearing when a human
   * actually follows the link.
   */
  const speedy = MARKDOWN_FEEDS.speedyapply!;
  const withQuery = parseTables(
    [
      "| Company | Position | Location | Posting | Age |",
      "| --- | --- | --- | --- | --- |",
      '| <strong>Acme</strong> | SDE | Pune, India | <a href="https://boards.greenhouse.io/acme/jobs/7?gh_jid=7">x</a> | 1d |',
    ].join("\n"),
    speedy,
  );
  check(
    "the apply URL keeps the parameters the employer needs",
    withQuery.rows[0]?.apply.includes("gh_jid=7") === true,
    withQuery.rows[0]?.apply ?? "none",
  );
}

function markdownRegistration() {
  section("Registration of the new sources, and of the rejected ones");

  for (const id of ["speedyapply", "lampzi"]) {
    const meta = SOURCE_META[id];
    check(`${id} is in the catalog`, meta !== undefined);
    check(`  ${id} is not a placeholder`, meta?.kind !== "PLACEHOLDER");
    check(`  ${id} has a connector`, getConnector(id) !== undefined);
    check(
      `  ${id} states no access requirement, because it has none`,
      meta?.accessRequirement === null,
    );
    check(
      `  ${id} records the date its terms were read`,
      (meta?.complianceNote ?? "").includes("2026-12-20"),
    );
  }

  const speedyConnector = getConnector("speedyapply")!;
  check(
    "speedyapply accepts only its own board",
    speedyConnector.validateBoard("intl").ok && !speedyConnector.validateBoard("usa").ok,
  );

  /*
   * The two that were assessed and rejected. Both must stay registered
   * with their reason, because a rejection that leaves no trace gets
   * re-litigated by the next person to read the brief.
   */
  for (const id of ["zapply", "vanshlists"]) {
    const meta = SOURCE_META[id];
    const blocker = SOURCE_BLOCKERS[id];
    check(`${id} is registered as a placeholder`, meta?.kind === "PLACEHOLDER");
    check(`  ${id} is not enabled`, meta?.enabledByDefault === false);
    check(`  ${id} has a dated blocker entry`, blocker?.checkedOn === "2026-12-20", blocker?.checkedOn);
    check(`  ${id} is not claimed to be implemented`, blocker?.implemented === false);
    check(`  ${id} offers a route to the same opportunities`, (blocker?.alternativeRoute ?? "").length > 0);
  }

  check(
    "zapply's own words are quoted, not paraphrased",
    (SOURCE_BLOCKERS.zapply?.reason ?? "").includes(
      "Do not resubmit the listings to third-party job aggregators or feeds",
    ),
  );
  check(
    "vanshlists records the measurement that decided it",
    (SOURCE_BLOCKERS.vanshlists?.reason ?? "").includes("go.vansh.nyc"),
  );
  check(
    "and is recorded as unimplemented rather than blocked — nothing is withheld",
    SOURCE_BLOCKERS.vanshlists?.status === "not-implemented",
  );

  // No candidate's data URL may be wired in while it is rejected.
  const wired = JSON.stringify([SOURCE_CATALOG, SOURCE_BLOCKERS]);
  check(
    "no raw data URL for a rejected list is wired into the catalog",
    !wired.includes("raw.githubusercontent.com/vanshb03") &&
      !wired.includes("raw.githubusercontent.com/zapplyjobs"),
  );
}

/* -------------------------------------------------------------------------- */
/*  Conditional requests                                                      */
/* -------------------------------------------------------------------------- */

async function conditionalRequests() {
  section("Not Modified is unchanged, not a failure");

  const LIST = JSON.stringify([
    {
      id: "a",
      title: "SWE Intern",
      company_name: "Acme",
      url: "https://acme.com/jobs/1",
      active: true,
      is_visible: true,
      locations: ["Pune, India"],
    },
  ]);

  let calls = 0;
  let sawIfNoneMatch: string | null = null;

  const serverFetch: typeof fetch = async (_url, init) => {
    calls++;
    const headers = new Headers(init?.headers as HeadersInit);
    const inm = headers.get("If-None-Match");
    if (calls > 1) sawIfNoneMatch = inm;

    if (inm === '"v1"') {
      return new Response(null, { status: 304 });
    }
    return new Response(LIST, {
      status: 200,
      headers: { ETag: '"v1"' },
    });
  };

  const http = createHttpClient({ minIntervalMs: 0, fetchImpl: serverFetch });
  const url = "https://raw.githubusercontent.com/x/y/list.json";

  const first = await http.getJson<unknown[]>(url);
  check("the first request fetches the list", Array.isArray(first) && first.length === 1);

  const second = await http.getJson<unknown[]>(url);
  check("the second request sends the ETag it was given", sawIfNoneMatch === '"v1"', String(sawIfNoneMatch));
  check("the server answered 304", calls === 2);

  /*
   * The whole point. A 304 that surfaced as a failure, or as an empty
   * list, would let close-missing retire every listing the source owns.
   */
  check(
    "a 304 returns the unchanged list rather than failing",
    Array.isArray(second) && second.length === 1,
    Array.isArray(second) ? `${second.length} item(s)` : "not an array",
  );
  check(
    "and the parser sees the same listing both times",
    JSON.stringify(first) === JSON.stringify(second),
  );

  // A server that stops offering a validator must not pin the old body.
  let bodyNow = JSON.stringify([{ id: "b" }]);
  const noValidator: typeof fetch = async () =>
    new Response(bodyNow, { status: 200 });
  const http2 = createHttpClient({ minIntervalMs: 0, fetchImpl: noValidator });
  await http2.getJson(url);
  bodyNow = JSON.stringify([{ id: "c" }]);
  const fresh = await http2.getJson<{ id: string }[]>(url);
  check(
    "a response with no ETag is never served from memory",
    fresh[0]?.id === "c",
    fresh[0]?.id ?? "none",
  );

  // A 304 with nothing cached is the server misbehaving, not an answer.
  const bogus: typeof fetch = async () => new Response(null, { status: 304 });
  const http3 = createHttpClient({
    minIntervalMs: 0,
    maxRetries: 0,
    fetchImpl: bogus,
  });
  let threw = false;
  try {
    await http3.getJson(url);
  } catch {
    threw = true;
  }
  check("an unsolicited 304 is an error, not an empty list", threw);
}

/* ===================== the two lists that publish JSON ================= */

/** A FresherFlow record, copied from the live file rather than invented. */
function ffRecord(over: Record<string, unknown> = {}) {
  return {
    company: "Microsoft",
    title: "Software Engineer I (Fresher)",
    type: "JOB",
    status: "PUBLISHED",
    locations: ["Hyderabad"],
    workMode: "ONSITE",
    applyLink: "https://apply.careers.microsoft.com/careers/job/1970393556957951",
    dateAdded: "2026-09-09",
    tags: ["FAANG"],
    notesHighlights: "Entry level software engineering, Hyderabad.",
    id: "job_2o5ytv",
    allowedPassoutYears: [2027],
    experienceMin: 0,
    experienceMax: 1,
    ...over,
  };
}

/** A Dreamwork record, likewise. */
function dwRecord(over: Record<string, unknown> = {}) {
  return {
    id: "712522f1-c82a-4911-9b5e-7be80d0da011",
    title: "Graphic Design Intern",
    company: "Fruitbowl Digital",
    companyDomain: "fruitbowl.digital",
    location: "Mumbai, Maharashtra, India",
    locationCountryCode: "IN",
    remoteType: "onsite",
    globalRemote: false,
    postedAt: "2026-12-19T21:21:43.000Z",
    url: "https://app.pyjamahr.com/careers?company=FruitbowlDigital&job_id=444396",
    ...over,
  };
}

const ffFeed = () => JSON_FEEDS.fresherflow!;
const dwFeed = () => JSON_FEEDS.dreamwork!;
const ffBody = (jobs: unknown[]) => JSON.stringify({ jobs });
const dwBody = (listings: unknown[]) => JSON.stringify({ listings });

function jsonReading() {
  section("JSON lists: reading a record");

  const result = parseRecords(ffBody([ffRecord()]), ffFeed(), 10);
  const job = result.jobs[0]!;
  check("a published record becomes one job", result.jobs.length === 1);
  check("the company is read", job.companyName === "Microsoft", job.companyName);
  check("the location is the first one listed", job.location === "Hyderabad", job.location ?? "none");
  check(
    "the apply URL is the employer's, with its parameters intact",
    job.applicationUrl === "https://apply.careers.microsoft.com/careers/job/1970393556957951",
    job.applicationUrl ?? "none",
  );
  check(
    "a record typed INTERNSHIP overrides the feed's default",
    parseRecords(ffBody([ffRecord({ type: "INTERNSHIP" })]), ffFeed(), 10).jobs[0]
      ?.employmentType === "Internship",
  );
  check(
    "a record typed JOB takes the feed's default",
    job.employmentType === "Full-time",
    job.employmentType ?? "none",
  );
  check(
    "the eligibility the list states is written into the description",
    job.descriptionText?.includes("Graduating years the list states as eligible: 2027") === true,
  );
  check(
    "the experience band the list states is written down",
    job.descriptionText?.includes("Experience, as listed: 0–1 years") === true,
  );
  check(
    "the list is credited",
    job.descriptionText?.includes("FresherFlow") === true,
  );

  /*
   * `dateAdded` is when this list indexed the role. Treating it as the
   * employer's posting date would make every backfilled row look freshly
   * posted, so it is recorded as what it is and nothing more.
   */
  check(
    "the list's own indexing date never becomes a posting date",
    job.postedAt === undefined && job.descriptionText?.includes("Added to this list on 2026-09-09") === true,
    job.postedAt ?? "unset",
  );
  check(
    "a stated postedAt is used",
    parseRecords(ffBody([ffRecord({ postedAt: "2026-12-01T00:00:00.000Z" })]), ffFeed(), 10)
      .jobs[0]?.postedAt === "2026-12-01T00:00:00.000Z",
  );
  check(
    "an unparseable postedAt is left unset rather than guessed",
    parseRecords(ffBody([ffRecord({ postedAt: "soon" })]), ffFeed(), 10).jobs[0]
      ?.postedAt === undefined,
  );

  const dw = parseRecords(dwBody([dwRecord()]), dwFeed(), 10).jobs[0]!;
  check(
    "a Dreamwork record becomes a job with its query-borne id intact",
    dw.applicationUrl?.includes("job_id=444396") === true,
    dw.applicationUrl ?? "none",
  );
  check("Dreamwork records default to Internship", dw.employmentType === "Internship");
  check(
    "a stated ISO timestamp is carried through",
    dw.postedAt === "2026-12-19T21:21:43.000Z",
    dw.postedAt ?? "none",
  );
}

function jsonClosed() {
  section("JSON lists: closed roles are never ingested as open");

  const mixed = parseRecords(
    ffBody([ffRecord(), ffRecord({ status: "EXPIRED", applyLink: "https://e.com/2" })]),
    ffFeed(),
    10,
  );
  check("an EXPIRED record yields no job", mixed.jobs.length === 1);
  check(
    "the number closed is reported rather than swallowed",
    mixed.warnings.some((w) => /1 record\(s\) the list marks as closed/.test(w)),
    mixed.warnings.join(" | "),
  );
  check(
    "any status that is not PUBLISHED is treated as closed",
    parseRecords(ffBody([ffRecord({ status: "DRAFT" }), ffRecord({ applyLink: "https://e.com/3" })]), ffFeed(), 10)
      .jobs.length === 1,
  );
  /*
   * A closed record being absent from the run is what lets the pipeline's
   * close-missing pass retire one we stored while it was still open.
   */
  check(
    "a closed record's id is absent from the run, so close-missing can retire it",
    !mixed.jobs.some((j) => j.externalId.includes("e.com/2")),
  );
}

function jsonScope() {
  section("JSON lists: India is read off the record, not the repository");

  check(
    "a record with no Indian location is outside scope even in an India-focused list",
    parseRecords(
      ffBody([ffRecord(), ffRecord({ locations: ["Berlin"], applyLink: "https://e.com/de" })]),
      ffFeed(),
      10,
    ).jobs.length === 1,
  );
  /*
   * 27 of FresherFlow's open roles state only "Remote". The list is
   * India-focused and they are very probably Indian, but the record does
   * not say so, and the brief is explicit that a listing's presence in an
   * India-focused repository is not evidence about the job. So they are
   * out of scope rather than assumed.
   */
  check(
    'a bare "Remote" is unknown, not India',
    parseRecords(
      ffBody([
        ffRecord(),
        ffRecord({
          locations: ["Remote"],
          workMode: "REMOTE",
          applyLink: "https://e.com/remote",
        }),
      ]),
      ffFeed(),
      10,
    ).jobs.length === 1,
  );
  check(
    "a stated ISO country code places the record",
    parseRecords(dwBody([dwRecord()]), dwFeed(), 10).jobs.length === 1,
  );
  check(
    "a record stating a non-Indian country is excluded",
    parseRecords(
      dwBody([
        dwRecord(),
        dwRecord({ locationCountryCode: "SG", location: "Singapore", url: "https://e.com/sg" }),
      ]),
      dwFeed(),
      10,
    ).jobs.length === 1,
  );
  check(
    "a role the list marks open worldwide is in scope",
    parseRecords(
      dwBody([
        dwRecord({
          locationCountryCode: "US",
          location: "Remote",
          globalRemote: true,
          url: "https://e.com/gr",
        }),
      ]),
      dwFeed(),
      10,
    ).jobs.length === 1,
  );
  check(
    "a record with no location at all is counted as unknown, not Indian",
    (() => {
      const r = parseRecords(
        dwBody([
          dwRecord(),
          dwRecord({ locationCountryCode: "", location: "", url: "https://e.com/u" }),
        ]),
        dwFeed(),
        10,
      );
      return (
        r.jobs.length === 1 &&
        r.warnings.some((w) => /stated no location at all/.test(w))
      );
    })(),
  );
}

function jsonFailures() {
  section("JSON lists: an unreadable file is a failure, not an empty list");

  const threw = (fn: () => unknown): boolean => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };

  check("invalid JSON throws", threw(() => parseRecords("{oops", ffFeed(), 10)));
  check(
    "a file with no records where they are expected throws",
    threw(() => parseRecords(JSON.stringify({ somethingElse: [] }), ffFeed(), 10)),
  );
  check(
    "records that are all out of scope throw rather than report an empty list",
    threw(() =>
      parseRecords(ffBody([ffRecord({ locations: ["Berlin"] })]), ffFeed(), 10),
    ),
  );
  check(
    "records that are all closed throw rather than report an empty list",
    threw(() => parseRecords(ffBody([ffRecord({ status: "EXPIRED" })]), ffFeed(), 10)),
  );
  check(
    "a record missing its apply link is rejected, not stored without one",
    (() => {
      const r = parseRecords(
        ffBody([ffRecord(), ffRecord({ applyLink: "", title: "No link" })]),
        ffFeed(),
        10,
      );
      return r.jobs.length === 1 && r.warnings.some((w) => /usable employer link/.test(w));
    })(),
  );
  check(
    "the limit is honoured",
    parseRecords(
      ffBody([ffRecord(), ffRecord({ applyLink: "https://e.com/x" })]),
      ffFeed(),
      1,
    ).jobs.length === 1,
  );
}

function mojibake() {
  section("Pay figures that arrived double-encoded");

  check(
    "cp1252-mangled UTF-8 is put back",
    repairMojibake("â‚¹25,000") === "₹25,000",
    repairMojibake("â‚¹25,000"),
  );
  check(
    "a range is repaired throughout",
    repairMojibake("â‚¹3.5L - â‚¹12L") === "₹3.5L - ₹12L",
  );
  check("correct text is left alone", repairMojibake("₹25,000") === "₹25,000");
  check("plain ASCII is left alone", repairMojibake("Microsoft") === "Microsoft");
  check(
    "genuine accented text is not mistaken for mojibake",
    repairMojibake("naïve") === "naïve" && repairMojibake("Zoë Ltd") === "Zoë Ltd",
  );
  check(
    "a repaired pay figure reaches the description",
    parseRecords(
      ffBody([ffRecord({ salaryRange: "â‚¹25,000", salaryPeriod: "MONTHLY" })]),
      ffFeed(),
      10,
    ).jobs[0]?.descriptionText?.includes("Pay, as listed: ₹25,000 (monthly)") === true,
  );
}

function jsonRegistration() {
  section("JSON lists: catalogue and registry");

  for (const id of ["fresherflow", "dreamwork"]) {
    const meta = SOURCE_META[id];
    check(`${id} is in the catalogue`, Boolean(meta));
    check(`${id} is enabled by default`, meta?.enabledByDefault === true);
    check(
      `${id} states how it complies`,
      (meta?.complianceNote?.length ?? 0) > 80,
    );
    check(
      `${id} has a real connector, not a placeholder`,
      getConnector(id)?.meta.id === id,
    );
    check(
      `${id} accepts only its own board`,
      getConnector(id)?.validateBoard("india").ok === true &&
        getConnector(id)?.validateBoard("nope").ok === false,
    );
  }

  for (const id of ["itjayesh", "tivrin"]) {
    check(`${id} is recorded as not implemented`, SOURCE_META[id]?.kind === "PLACEHOLDER");
    check(`${id} is not enabled`, SOURCE_META[id]?.enabledByDefault === false);
    const blocker = SOURCE_BLOCKERS[id];
    check(`${id} says why, in the blockers file`, Boolean(blocker));
    check(
      `${id} names what would change the decision`,
      (blocker?.nextAction?.length ?? 0) > 40,
    );
    check(
      `${id} was checked on a stated date`,
      /^\d{4}-\d{2}-\d{2}$/.test(blocker?.checkedOn ?? ""),
      blocker?.checkedOn ?? "none",
    );
  }

  check(
    "every list the catalogue enables has a connector registered",
    ["speedyapply", "lampzi", "fresherflow", "dreamwork"].every(
      (id) => getConnector(id)?.meta.id === id,
    ),
  );
}

async function main() {
  console.log("GitHub-hosted opportunity lists\n");

  schema();
  optionalFields();
  urls();
  closedListings();
  upstreamFailures();
  repeatedIngestion();
  classification();
  countries();
  duplicates();
  registration();
  await licence();

  markdownCells();
  markdownParsing();
  markdownScope();
  markdownFailures();
  markdownIdentity();
  markdownRegistration();

  jsonReading();
  jsonClosed();
  jsonScope();
  jsonFailures();
  mojibake();
  jsonRegistration();
  await conditionalRequests();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
