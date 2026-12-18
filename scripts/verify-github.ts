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
  classifyCategory,
  classifyType,
  isValidationFailure,
  normalize,
  type NormalizedJob,
} from "../src/server/ingestion/normalize";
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

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
