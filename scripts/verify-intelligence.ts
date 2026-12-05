/**
 * Test suite for the job intelligence layer.
 *
 * Runs entirely offline: rules extraction is deterministic, and the LLM path
 * is exercised through stub providers that simulate timeouts, malformed
 * output and hallucinated quotes. No database, no network, no API key.
 *
 * Run with `npm run verify:intelligence`.
 */
import {
  convertToMonthlyInr,
  detectCurrency,
  RATE_DATE,
} from "../src/server/intelligence/compensation/currency";
import { evaluateEligibility } from "../src/server/intelligence/eligibility/engine";
import { recommend } from "../src/server/recommendations/engine";
import type { CatalogJob } from "../src/server/catalog/types";
import { extractCompensation } from "../src/server/intelligence/extract/compensation";
import {
  extractBranches,
  extractDegrees,
  extractEligibility,
  extractGradBatches,
  extractMaxBacklogs,
  extractMinCgpa,
} from "../src/server/intelligence/extract/eligibility";
import {
  extractDeadline,
  extractDocuments,
  extractDuration,
} from "../src/server/intelligence/extract/fields";
import { extractSkills } from "../src/server/intelligence/extract/skills";
import { splitSections } from "../src/server/intelligence/extract/support";
import {
  EXTRACTION_VERSION,
  runRulesExtraction,
  type ExtractionInput,
} from "../src/server/intelligence/extract";
import {
  applyLlmResponse,
  enhanceWithLlm,
  parseLlmResponse,
  snippetIsGrounded,
} from "../src/server/intelligence/llm/enhance";
import {
  MemoryBudgetTracker,
  parseDuration,
  parseRetryAfterMs,
} from "../src/server/intelligence/llm/budget";
import {
  describeLlmConfig,
  readLlmConfig,
} from "../src/server/intelligence/llm/config";
import {
  GroqAuthError,
  GroqProvider,
  GroqRateLimitError,
  GroqServerError,
} from "../src/server/intelligence/llm/groq";
import type { LlmProvider } from "../src/server/intelligence/llm/provider";
import {
  processBatch,
  processListing,
  validateIntelligence,
} from "../src/server/intelligence/pipeline";
import { MemoryIntelligenceStore } from "../src/server/intelligence/store/memory-store";
import { resolveSkill } from "../src/server/intelligence/taxonomy/skills";
import { isKnown, type JobIntelligence } from "../src/server/intelligence/types";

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

function input(patch: Partial<ExtractionInput> = {}): ExtractionInput {
  return {
    opportunityId: "opp-1",
    title: "Software Engineer Intern",
    descriptionText: "We are hiring.",
    applicationUrl: "https://example.com/apply",
    ...patch,
  };
}

/* ========================================================================== */
section("Skill taxonomy and aliases");

check("JS resolves to JavaScript", resolveSkill("JS")?.id === "javascript");
check("Postgres resolves to PostgreSQL", resolveSkill("Postgres")?.id === "postgresql");
check("node.js resolves to Node.js", resolveSkill("node.js")?.id === "nodejs");
check("k8s resolves to Kubernetes", resolveSkill("k8s")?.id === "kubernetes");
check("unknown term resolves to nothing", resolveSkill("flibbertigibbet") === null);

const multiSkill = extractSkills({
  description:
    "Requirements:\n- Strong experience with React, TypeScript and Node.js\n- Familiarity with PostgreSQL",
  sections: splitSections(
    "Requirements:\n- Strong experience with React, TypeScript and Node.js\n- Familiarity with PostgreSQL",
  ),
  title: "Frontend Engineer",
});

check(
  "multiple skills are extracted from one listing",
  multiSkill.required.length >= 3,
  multiSkill.required.map((s) => s.name).join(", "),
);
check(
  "a 'familiarity with' line is preferred, not required",
  multiSkill.preferred.some((s) => s.skillId === "postgresql") &&
    !multiSkill.required.some((s) => s.skillId === "postgresql"),
  `required=${multiSkill.required.map((s) => s.name)} preferred=${multiSkill.preferred.map((s) => s.name)}`,
);

/* ---- false positives: the thing that makes naive extraction useless ---- */
section("Skill extraction — false positives");

const goTrap = extractSkills({
  description: "Please go to our careers page. We will go through applications weekly.",
  sections: [],
  title: "Marketing Associate",
});
check(
  '"go to" does not become the Go language',
  !goTrap.required.some((s) => s.skillId === "golang") &&
    !goTrap.preferred.some((s) => s.skillId === "golang"),
  goTrap.preferred.map((s) => s.name).join(", "),
);

const cTrap = extractSkills({
  description: "You will join a C-level reporting line in a fast-paced company.",
  sections: [],
  title: "Executive Assistant",
});
check(
  'a stray "C" does not become the C language',
  !cTrap.required.some((s) => s.skillId === "c") &&
    !cTrap.preferred.some((s) => s.skillId === "c"),
);

const negated = extractSkills({
  description: "Requirements:\n- No prior experience with React is required; we will teach you.",
  sections: splitSections(
    "Requirements:\n- No prior experience with React is required; we will teach you.",
  ),
  title: "Trainee",
});
check(
  "a negated skill mention is not a requirement",
  !negated.required.some((s) => s.skillId === "react"),
  negated.required.map((s) => s.name).join(", "),
);
check(
  "the negation is reported as a warning rather than silently dropped",
  negated.warnings.some((w) => w.toLowerCase().includes("negate")),
);

const overlap = extractSkills({
  description: "Requirements:\n- Must have React Native experience",
  sections: splitSections("Requirements:\n- Must have React Native experience"),
  title: "Mobile Engineer",
});
check(
  "React Native claims its span; React does not also fire",
  overlap.required.some((s) => s.skillId === "react-native") &&
    !overlap.required.some((s) => s.skillId === "react"),
  overlap.required.map((s) => s.name).join(", "),
);

/* ---- real-world heading phrasings ---- */
// Regression: real ATS postings title their requirements block "What you
// need" far more often than "Requirements". Missing that silently demoted
// genuine requirements to "preferred".
for (const heading of [
  "What you need",
  "What you'll need",
  "What you'll bring",
  "We're looking for",
  "Requirements",
  "Minimum qualifications",
]) {
  const body = `${heading}:
- Experience with Kubernetes`;
  const parsed = extractSkills({
    description: body,
    sections: splitSections(body),
    title: "Platform Engineer",
  });
  check(
    `"${heading}" is treated as a requirements section`,
    parsed.required.some((s) => s.skillId === "kubernetes"),
    `required=${parsed.required.map((s) => s.name)} preferred=${parsed.preferred.map((s) => s.name)}`,
  );
}

for (const heading of ["Bonus if you", "Nice to have", "Preferred qualifications"]) {
  const body = `${heading}:
- Experience with Kubernetes`;
  const parsed = extractSkills({
    description: body,
    sections: splitSections(body),
    title: "Platform Engineer",
  });
  check(
    `"${heading}" stays preferred, not required`,
    parsed.preferred.some((s) => s.skillId === "kubernetes") &&
      !parsed.required.some((s) => s.skillId === "kubernetes"),
  );
}

/* ---- the central invariant ---- */
section("Inferred skills are never requirements");

const inferred = extractSkills({
  description: "Join our team building great products.",
  sections: [],
  title: "Backend Engineer",
});

check(
  "role association produces inferred skills",
  inferred.inferred.length > 0,
);
check(
  "inferred skills are kept out of required",
  inferred.required.length === 0,
);
check(
  "every inferred skill is marked INFERRED",
  inferred.inferred.every((s) => s.requirement === "INFERRED"),
);
check(
  "inferred skills carry no snippet, because nothing in the text says them",
  inferred.inferred.every((s) => s.snippet === null),
);
check(
  "inferred skills are lower confidence than extracted ones",
  inferred.inferred.every((s) => s.confidence <= 0.5),
);

/* ========================================================================== */
section("Eligibility extraction — never invent");

check(
  "graduation batch is extracted when stated with a batch keyword",
  JSON.stringify(extractGradBatches("Eligibility: 2026 and 2027 batch only").value) ===
    JSON.stringify([2026, 2027]),
  JSON.stringify(extractGradBatches("Eligibility: 2026 and 2027 batch only").value),
);
check(
  "a batch range is expanded",
  JSON.stringify(
    extractGradBatches("Open to the 2026 - 2028 graduating batches").value,
  ) === JSON.stringify([2026, 2027, 2028]),
);
// A bare year is far more often a copyright line than an eligibility rule.
check(
  "a bare year with no batch context is NOT a graduation requirement",
  extractGradBatches("Copyright 2027 Acme Corp. Founded in 2019.").value === null,
);
check(
  "no batch statement yields null, not a default",
  extractGradBatches("We are hiring engineers.").value === null,
);
check(
  "a found batch carries its evidence snippet",
  (extractGradBatches("Eligibility: 2027 batch").snippet ?? "").includes("2027"),
);

check("CGPA is extracted", extractMinCgpa("Minimum 7.5 CGPA required").value === 7.5);
check(
  "a percentage cut-off converts to a 10-point scale",
  extractMinCgpa("Minimum 60% marks throughout").value === 6,
);
check(
  "the percentage conversion is disclosed in the note",
  (extractMinCgpa("Minimum 60% marks throughout").note ?? "").includes("%"),
);
check("no CGPA stated yields null", extractMinCgpa("We want great people").value === null);
check(
  "an implausible CGPA is rejected rather than stored",
  extractMinCgpa("CGPA of 45 required").value === null,
);

check(
  "no backlogs is captured as zero",
  extractMaxBacklogs("Candidates must have no active backlogs").value === 0,
);
check(
  "a backlog limit is captured",
  extractMaxBacklogs("Maximum 2 backlogs allowed").value === 2,
);
check(
  '"backlogs allowed" with no number stays null, not unlimited',
  extractMaxBacklogs("Backlogs are allowed").value === null,
);
check(
  "that case still records evidence so it is not mistaken for silence",
  extractMaxBacklogs("Backlogs are allowed").snippet !== null,
);

check(
  "degree is extracted from a requirement sentence",
  (extractDegrees("Candidates must have a B.Tech or M.Tech degree").value ?? []).includes(
    "B.Tech",
  ),
);
check(
  "a degree mentioned outside a requirement context is ignored",
  extractDegrees("Our founders met during their B.Tech days.").value === null,
);
// Regression: /b\.?\s?e\.?/i matches the English word "be", so a line like
// "must be able to travel" was registering as a B.E. degree requirement.
const BE_TRAP = "Requirements:\n- You must be able to travel";
const BE_REAL = "Requirements:\n- B.E. in Computer Science";
const BE_SPELLED = "Requirements:\n- bachelor of engineering required";
const BTECH_REQ = "Requirements:\n- B.Tech in CSE";
const BTECH_NEED = "What you need:\n- B.Tech in CSE";

check(
  'the word "be" is not a B.E. degree',
  extractDegrees(BE_TRAP).value === null,
  JSON.stringify(extractDegrees(BE_TRAP).value),
);
check(
  "a real B.E. abbreviation is still matched",
  (extractDegrees(BE_REAL).value ?? []).includes("B.E."),
);
check(
  "the spelled-out form is matched in any case",
  (extractDegrees(BE_SPELLED).value ?? []).includes("B.E."),
);

// Regression: the context vocabulary had "required" but not "requirements",
// so a degree under a plain "Requirements:" heading was missed entirely.
check(
  'a degree under a "Requirements:" heading is found',
  (extractDegrees(BTECH_REQ).value ?? []).includes("B.Tech"),
  JSON.stringify(extractDegrees(BTECH_REQ).value),
);
check(
  'a degree under a "What you need:" heading is found',
  (extractDegrees(BTECH_NEED).value ?? []).includes("B.Tech"),
);

check(
  '"any branch" is recognised as open',
  JSON.stringify(
    extractBranches("Students from any branch are eligible").value,
  ) === JSON.stringify(["Any"]),
);

/* ========================================================================== */
section("Conflicting and partial eligibility");

const conflicting = extractEligibility(
  [
    "Eligibility:",
    "- 2026 batch only",
    "- Minimum 8.0 CGPA",
    "- No active backlogs",
    "- B.Tech in CSE or IT",
  ].join("\n"),
);

check(
  "all four criteria extract together",
  isKnown(conflicting.gradBatches) &&
    isKnown(conflicting.minCgpa) &&
    isKnown(conflicting.maxBacklogs) &&
    isKnown(conflicting.degrees),
);
check(
  "each extracted criterion has its own evidence",
  [
    conflicting.gradBatches,
    conflicting.minCgpa,
    conflicting.maxBacklogs,
  ].every((f) => f.snippet !== null && f.snippet.length > 0),
);

/* ========================================================================== */
section("Compensation — undisclosed is not unpaid");

const unpaidCase = extractCompensation({ description: "This is an unpaid internship." });
check("explicit unpaid is recognised", unpaidCase.compensation.kind === "unpaid");
check("unpaid carries evidence", unpaidCase.evidence.snippet !== null);

const silentCase = extractCompensation({ description: "Join our engineering team." });
check(
  "silence is undisclosed, NOT unpaid",
  silentCase.compensation.kind === "undisclosed",
);
check(
  "undisclosed carries no salary figures",
  silentCase.compensation.min === null && silentCase.compensation.monthlyInrMin === null,
);
check(
  "the note spells out that undisclosed differs from unpaid",
  (silentCase.evidence.note ?? "").toLowerCase().includes("unpaid"),
);

const withheld = extractCompensation({
  description: "Compensation: competitive salary based on experience.",
});
check(
  "an explicitly withheld figure is still undisclosed",
  withheld.compensation.kind === "undisclosed",
);
check(
  "but it records what the employer said",
  withheld.compensation.rawText !== null,
);

const monthly = extractCompensation({
  description: "Stipend: ₹50,000 per month for the duration of the internship.",
});
check(
  "a monthly INR stipend parses",
  monthly.compensation.min === 50000 && monthly.compensation.period === "month",
  `${monthly.compensation.min} / ${monthly.compensation.period}`,
);
check(
  "an INR monthly figure needs no approximation",
  monthly.compensation.isApproximate === false,
);

const annual = extractCompensation({
  description: "Salary: 12 LPA per annum.",
});
check(
  "annual INR converts to a monthly equivalent",
  annual.compensation.monthlyInrMin === 100000,
  String(annual.compensation.monthlyInrMin),
);
check(
  "an annual-to-monthly conversion is flagged approximate",
  annual.compensation.isApproximate === true,
);

const usd = extractCompensation({
  description: "Compensation: $120,000 per year.",
});
check(
  "a foreign currency converts to monthly INR",
  (usd.compensation.monthlyInrMin ?? 0) > 0 && usd.compensation.currency === "USD",
  String(usd.compensation.monthlyInrMin),
);
check(
  "a converted figure records the rate date so staleness is visible",
  usd.compensation.conversionRateDate === RATE_DATE,
);
check(
  "the employer's own wording is preserved alongside the estimate",
  usd.compensation.rawText !== null,
);

const hourly = extractCompensation({ description: "Pay: $25 per hour." });
check(
  "hourly pay normalises",
  hourly.compensation.period === "hour" && (hourly.compensation.monthlyInrMin ?? 0) > 0,
);

/* ---- ambiguous compensation ---- */
section("Ambiguous compensation");

const noPeriod = extractCompensation({ description: "Compensation: 50,000." });
check(
  "a figure with no period does not become a salary",
  noPeriod.compensation.min === null,
  String(noPeriod.compensation.min),
);

const yearTrap = extractCompensation({
  description: "Eligibility: 2027 batch. Applications open now.",
});
check(
  "a graduation year is not mistaken for compensation",
  yearTrap.compensation.kind === "undisclosed" && yearTrap.compensation.min === null,
);

const perf = extractCompensation({
  description: "This is a commission-only sales role.",
});
check(
  "commission-only is its own category, not unpaid",
  perf.compensation.kind === "performance-based",
);

check(
  "an unsupported currency yields no conversion rather than a wrong number",
  convertToMonthlyInr(1000, "XYZ", "month").monthlyInr === null,
);
check("currency symbols are detected", detectCurrency("₹5000") === "INR");
check("pound is detected", detectCurrency("£40,000") === "GBP");

/* ========================================================================== */
section("Other fields");

check(
  "internship duration in months is extracted",
  extractDuration("Duration: 6 months").value === 6,
);
check(
  "a duration in weeks converts to months",
  (extractDuration("Duration: 12 weeks").value ?? 0) > 2.5,
);
check("no duration stated yields null", extractDuration("Join us").value === null);

check(
  "a deadline on a deadline line is extracted",
  (extractDeadline("Application deadline: 15 January 2027").value ?? "").startsWith(
    "2027-01-15",
  ),
  String(extractDeadline("Application deadline: 15 January 2027").value),
);
// Fabricating a deadline is one of the most harmful possible errors.
check(
  "a date with no deadline context is NOT a deadline",
  extractDeadline("The programme starts on 1 June 2027.").value === null,
);
check(
  "an undisclosed deadline stays null",
  extractDeadline("Apply soon!").value === null,
);
check(
  "an ambiguous d/m vs m/d date is skipped rather than guessed",
  extractDeadline("Last date: 05/06/2027").value === null,
);

const docs = extractDocuments(
  "To apply:\nPlease submit your resume and a cover letter.",
  splitSections("To apply:\nPlease submit your resume and a cover letter."),
);
check(
  "required documents are extracted",
  (docs.value ?? []).includes("Resume/CV") && (docs.value ?? []).includes("Cover letter"),
  JSON.stringify(docs.value),
);

/* ========================================================================== */
section("Missing fields");

const sparse = runRulesExtraction(
  input({ descriptionText: "We are hiring a backend engineer. Apply now." }),
);

check(
  "a sparse description still produces a record",
  sparse.opportunityId === "opp-1",
);
check(
  "missing fields are listed explicitly",
  sparse.unknownFields.includes("gradBatches") &&
    sparse.unknownFields.includes("minCgpa") &&
    sparse.unknownFields.includes("deadline"),
  sparse.unknownFields.join(", "),
);
check(
  "nothing is invented for the missing fields",
  sparse.eligibility.gradBatches.value === null &&
    sparse.eligibility.minCgpa.value === null &&
    sparse.deadline.value === null,
);
check(
  "the application URL is preserved",
  sparse.applicationUrl === "https://example.com/apply",
);
check(
  "the original description is preserved verbatim",
  sparse.sourceDescription === "We are hiring a backend engineer. Apply now.",
);

const empty = runRulesExtraction(input({ descriptionText: null }));
check("a null description does not crash", empty.status !== undefined);
check(
  "a null description is warned about",
  empty.warnings.some((w) => w.includes("No description")),
);

/* ========================================================================== */
section("Eligibility engine — missing info is not a pass");

const strictJob: JobIntelligence = runRulesExtraction(
  input({
    descriptionText:
      "Eligibility:\n- 2027 batch only\n- Minimum 8.0 CGPA\n- No active backlogs",
  }),
);

const unknownGrad = evaluateEligibility(strictJob, { gradYear: null });
check(
  "an unknown graduation year does NOT satisfy a stated batch requirement",
  unknownGrad.verdict === "INSUFFICIENT_INFO",
  unknownGrad.verdict,
);
check(
  "the batch check reports unknown, not pass",
  unknownGrad.checks.find((c) => c.criterion === "gradBatches")?.outcome === "unknown",
);
check(
  "an unknown is not counted as a blocker",
  unknownGrad.blockers.length === 0,
);
check(
  "the user is told which profile field to fill in",
  unknownGrad.missingProfileFields.includes("gradYear"),
  unknownGrad.missingProfileFields.join(", "),
);

const wrongBatch = evaluateEligibility(strictJob, {
  gradYear: 2029,
  cgpa: 9,
  backlogs: 0,
});
check(
  "a wrong graduation year is ineligible",
  wrongBatch.verdict === "INELIGIBLE",
  wrongBatch.verdict,
);
check(
  "the blocker is identified as a hard one",
  wrongBatch.blockers.some((b) => b.criterion === "gradBatches" && b.isHardBlocker),
);
check(
  "the blocker explains itself with the employer's requirement",
  (wrongBatch.blockers[0]?.required ?? "").includes("2027"),
);
check(
  "the blocker cites the employer's own words",
  wrongBatch.blockers[0]?.evidence !== null,
);

const eligible = evaluateEligibility(strictJob, {
  gradYear: 2027,
  cgpa: 8.5,
  backlogs: 0,
});
check("a fully matching profile is eligible", eligible.verdict === "ELIGIBLE", eligible.verdict);
check("every check passed", eligible.blockers.length === 0 && eligible.unknowns.length === 0);

const lowCgpa = evaluateEligibility(strictJob, {
  gradYear: 2027,
  cgpa: 6,
  backlogs: 0,
});
check("a CGPA below the cut-off is ineligible", lowCgpa.verdict === "INELIGIBLE");

// A blocker is decisive even when something else is unknown.
const blockerAndUnknown = evaluateEligibility(strictJob, {
  gradYear: 2029,
  cgpa: null,
  backlogs: null,
});
check(
  "a hard blocker outranks unknowns",
  blockerAndUnknown.verdict === "INELIGIBLE",
  blockerAndUnknown.verdict,
);

const openJob = runRulesExtraction(
  input({ descriptionText: "We are hiring a backend engineer." }),
);
const noCriteria = evaluateEligibility(openJob, { gradYear: null });
check(
  "a job with no stated criteria is probably eligible, not confirmed eligible",
  noCriteria.verdict === "PROBABLY_ELIGIBLE",
  noCriteria.verdict,
);
check(
  "a silent employer creates no unknowns to resolve",
  noCriteria.unknowns.length === 0,
);

check(
  "skills never change the verdict",
  evaluateEligibility(strictJob, {
    gradYear: 2027,
    cgpa: 8.5,
    backlogs: 0,
    skills: [],
  }).verdict === "ELIGIBLE",
);

/* ========================================================================== */
section("LLM — timeouts, malformed output and hallucination");

const DESCRIPTION =
  "About the role\nWe are hiring interns.\n\nEligibility:\nOnly students graduating in 2028 may apply.\nA minimum CGPA of 7.2 is needed.";

// Long enough to clear the "too short to be worth a model call" guard, so
// these tests exercise the provider path rather than the short-circuit.
const LONG_DESCRIPTION =
  "We are hiring summer interns to join the platform team. You will work " +
  "alongside senior engineers on production services and ship real features.";

const baseIntel = runRulesExtraction(
  input({ descriptionText: LONG_DESCRIPTION }),
);

function stubProvider(behaviour: () => Promise<string>): LlmProvider {
  return { id: "stub", available: true, complete: behaviour };
}

async function runLlmTests() {
const timeoutResult = await enhanceWithLlm(baseIntel, {
  provider: stubProvider(
    () => new Promise((resolve) => setTimeout(() => resolve("{}"), 5000)),
  ),
  timeoutMs: 50,
  maxAttempts: 1,
});
check(
  "an LLM timeout returns the rules result unchanged",
  timeoutResult.intelligence === baseIntel && timeoutResult.filled.length === 0,
);
check(
  "the timeout is reported, not swallowed",
  (timeoutResult.skippedReason ?? "").toLowerCase().includes("timed out"),
  timeoutResult.skippedReason,
);

const malformed = await enhanceWithLlm(baseIntel, {
  provider: stubProvider(async () => "this is not JSON at all"),
  maxAttempts: 2,
});
check(
  "malformed LLM output does not fail extraction",
  malformed.intelligence === baseIntel,
);
check(
  "malformed output is reported",
  (malformed.skippedReason ?? "").length > 0,
);

const throwing = await enhanceWithLlm(baseIntel, {
  provider: stubProvider(async () => {
    throw new Error("503 upstream unavailable");
  }),
  maxAttempts: 2,
});
check(
  "a provider outage does not block the pipeline",
  throwing.intelligence === baseIntel && throwing.skippedReason !== undefined,
);

check("a markdown fence is stripped", parseLlmResponse('```json\n{"a":1}\n```') !== null);
check("plain prose parses to null", parseLlmResponse("hello") === null);
check("a JSON array is rejected", parseLlmResponse("[1,2]") === null);

check(
  "a grounded snippet is accepted",
  snippetIsGrounded("graduating in 2028", DESCRIPTION),
);
check(
  "an invented quote is rejected",
  !snippetIsGrounded("graduating in 2031", DESCRIPTION),
);
check(
  "whitespace differences do not reject a real quote",
  snippetIsGrounded("graduating   in\n2028", DESCRIPTION),
);

/* ---- the hallucination guard, end to end ---- */
const groundedIntel = runRulesExtraction(
  input({ descriptionText: "We are hiring interns for the summer." }),
);

const hallucinated = applyLlmResponse(
  groundedIntel,
  {
    gradBatches: { value: [2028], snippet: "only the 2028 batch may apply" },
    minCgpa: { value: 9.5, snippet: "a minimum CGPA of 9.5" },
  },
  "We are hiring interns for the summer.",
);
check(
  "values whose quotes are not in the description are discarded",
  hallucinated.intelligence.eligibility.gradBatches.value === null &&
    hallucinated.intelligence.eligibility.minCgpa.value === null,
);
check(
  "discarded LLM values are recorded as a warning",
  hallucinated.intelligence.warnings.some((w) => w.includes("ungrounded")),
);

const accepted = applyLlmResponse(
  { ...groundedIntel, sourceDescription: DESCRIPTION },
  {
    gradBatches: { value: [2028], snippet: "graduating in 2028" },
    minCgpa: { value: 20, snippet: "A minimum CGPA of 7.2 is needed" },
  },
  DESCRIPTION,
);
check(
  "a grounded, valid value is accepted",
  JSON.stringify(accepted.intelligence.eligibility.gradBatches.value) ===
    JSON.stringify([2028]),
);
check(
  "an out-of-range value is rejected even with a real quote",
  accepted.intelligence.eligibility.minCgpa.value === null,
);
check(
  "LLM-sourced values are marked as such",
  accepted.intelligence.eligibility.gradBatches.method === "llm",
);
check(
  "the pipeline records that the LLM contributed",
  accepted.intelligence.pipeline.includes("llm"),
);

/* ---- the LLM must not overwrite proven values ---- */
const provenIntel = runRulesExtraction(
  input({ descriptionText: "Eligibility: 2026 batch only." }),
);
const overwrite = applyLlmResponse(
  provenIntel,
  { gradBatches: { value: [2030], snippet: "Eligibility: 2026 batch only." } },
  "Eligibility: 2026 batch only.",
);
/* ---- configuration safety ---- */
section("LLM configuration");

/** Async variant: restores the environment only after the body settles. */
async function withEnvAsync<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const unset = withEnv(
  { LLM_PROVIDER: undefined, GROQ_API_KEY: undefined },
  readLlmConfig,
);
check(
  "no configuration means rules-only",
  unset.provider === "rules-only" && unset.enabled === false,
);

const keyOnly = withEnv(
  { LLM_PROVIDER: undefined, GROQ_API_KEY: "gsk_" + "a".repeat(40) },
  readLlmConfig,
);
check(
  "a key alone does not switch the provider on",
  keyOnly.provider === "rules-only" && keyOnly.enabled === false,
);
check(
  "but it says why the key is being ignored",
  keyOnly.warnings.some((w) => w.includes("LLM_PROVIDER")),
);

// The guarantee this phase is built on: no accidental billing.
for (const paid of ["anthropic", "openai", "gemini", "mistral"]) {
  const cfg = withEnv({ LLM_PROVIDER: paid, GROQ_API_KEY: undefined }, readLlmConfig);
  check(
    `LLM_PROVIDER=${paid} is rejected, not silently used`,
    cfg.provider === "rules-only" &&
      cfg.enabled === false &&
      cfg.errors.some((e) => e.includes("paid provider")),
  );
}

const typo = withEnv({ LLM_PROVIDER: "grok" }, readLlmConfig);
check(
  "a typo'd provider is an error rather than a fallback",
  typo.enabled === false && typo.errors.length > 0,
  typo.errors[0],
);

const noKey = withEnv(
  { LLM_PROVIDER: "groq", GROQ_API_KEY: undefined },
  readLlmConfig,
);
check(
  "groq without a key is a configuration error",
  noKey.enabled === false && noKey.errors.some((e) => e.includes("GROQ_API_KEY")),
);

const good = withEnv(
  { LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_" + "b".repeat(40) },
  readLlmConfig,
);
check("a valid groq config enables the provider", good.enabled === true);
check(
  "the default model is the free gpt-oss-20b",
  good.groq.model === "openai/gpt-oss-20b",
  good.groq.model,
);
check(
  "the base URL defaults to Groq's OpenAI-compatible endpoint",
  good.groq.baseUrl === "https://api.groq.com/openai/v1",
);

const disabled = withEnv(
  {
    LLM_PROVIDER: "groq",
    GROQ_API_KEY: "gsk_" + "c".repeat(40),
    LLM_ENABLED: "false",
  },
  readLlmConfig,
);
check("LLM_ENABLED=false disables a valid provider", disabled.enabled === false);

check(
  "the describe helper never leaks the API key",
  !JSON.stringify(describeLlmConfig(good)).includes("bbbb"),
);

/* ---- budget enforcement ---- */
section("Free-tier budget");

const budgetCfg = {
  LLM_PROVIDER: "groq",
  GROQ_API_KEY: "gsk_" + "d".repeat(40),
  LLM_DAILY_REQUEST_BUDGET: "2",
  LLM_DAILY_TOKEN_BUDGET: "100000",
  LLM_MIN_REQUEST_INTERVAL_MS: "0",
};

await withEnvAsync(budgetCfg, async () => {
  const { resetLlmConfig } = await import(
    "../src/server/intelligence/llm/config"
  );
  resetLlmConfig();

  const tracker = new MemoryBudgetTracker();

  check("a fresh budget allows a request", (await tracker.check()).allowed);

  const spend = {
    provider: "groq",
    model: "openai/gpt-oss-20b",
    usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    latencyMs: 10,
    status: "ok",
  };

  await tracker.record(spend);
  check("one request still leaves room", (await tracker.check()).allowed);

  await tracker.record(spend);
  const spent = await tracker.check();
  check(
    "the request budget stops further calls",
    !spent.allowed && spent.reason.includes("request budget"),
    spent.allowed ? "still allowed" : spent.reason,
  );

  const status = await tracker.status();
  check("status reports the spend", status.requestsUsed === 2 && status.tokensUsed === 300);
  check("status reports exhaustion", status.exhausted === true);
  check("usage is logged per request", tracker.recentRequests().length === 2);

  /* --- exhaustion must not break extraction --- */
  const exhaustedResult = await enhanceWithLlm(baseIntel, {
    provider: stubProvider(async () => {
      throw new Error("the model must not be called when the budget is spent");
    }),
    budget: tracker,
  });

  check(
    "an exhausted budget skips the model without failing extraction",
    exhaustedResult.intelligence === baseIntel,
  );
  check(
    "and says the budget is why",
    (exhaustedResult.skippedReason ?? "").includes("budget"),
    exhaustedResult.skippedReason,
  );

  /* --- provider rate limit --- */
  const limited = new MemoryBudgetTracker();
  await limited.noteRateLimit(60_000);
  const blocked = await limited.check();
  check(
    "a provider rate limit blocks further requests",
    !blocked.allowed && blocked.reason.includes("rate limit"),
  );
  check(
    "and reports how long to wait",
    blocked.allowed === false && (blocked.retryAfterMs ?? 0) > 50_000,
  );

  const limitedStatus = await limited.status();
  check("status surfaces the rate-limit window", limitedStatus.rateLimitedUntil !== null);

  resetLlmConfig();
});

check(
  "retry-after seconds are parsed",
  parseRetryAfterMs(new Headers({ "retry-after": "3" })) === 3000,
);
check(
  "Groq's duration format is parsed",
  parseDuration("7.66s") === 7660,
  String(parseDuration("7.66s")),
);
check("compound durations are parsed", parseDuration("2m59s") === 179000, String(parseDuration("2m59s")));
check("garbage durations return null", parseDuration("soon") === null);
check(
  "x-ratelimit-reset is used when retry-after is absent",
  parseRetryAfterMs(new Headers({ "x-ratelimit-reset-requests": "2s" })) === 2000,
);

/* ---- Groq provider error handling ---- */
section("Groq provider");

function groqWith(handler: () => Promise<Response>) {
  return new GroqProvider(
    {
      provider: "groq",
      enabled: true,
      groq: {
        apiKey: "gsk_" + "e".repeat(40),
        model: "openai/gpt-oss-20b",
        baseUrl: "https://api.groq.com/openai/v1",
      },
      limits: {
        maxTokensPerJob: 1200,
        dailyRequestBudget: 100,
        dailyTokenBudget: 100000,
        minRequestIntervalMs: 0,
        timeoutMs: 5000,
        maxAttempts: 2,
        maxDescriptionChars: 12000,
      },
      errors: [],
      warnings: [],
    },
    handler as unknown as typeof fetch,
  );
}

function chatResponse(content: string, usage?: Record<string, number>) {
  return new Response(
    JSON.stringify({
      model: "openai/gpt-oss-20b",
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: usage ?? {
        prompt_tokens: 120,
        completion_tokens: 30,
        total_tokens: 150,
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const okProvider = groqWith(async () => chatResponse('{"minCgpa":null}'));
const okResult = await okProvider.completeDetailed({ system: "s", user: "u" });
check("a successful completion returns its text", okResult.text.includes("minCgpa"));
check(
  "token usage is reported",
  okResult.usage?.totalTokens === 150,
  JSON.stringify(okResult.usage),
);
check("the answering model is reported", okResult.model === "openai/gpt-oss-20b");

const authProvider = groqWith(async () => {
  return new Response('{"error":{"message":"invalid api key"}}', { status: 401 });
});
const authErr = await authProvider
  .completeDetailed({ system: "s", user: "u" })
  .then(() => null)
  .catch((e) => e);
check("a 401 raises a typed auth error", authErr instanceof GroqAuthError);
check("an auth error is marked non-retryable", authErr.retryable === false);

const limitProvider = groqWith(
  async () =>
    new Response("rate limited", {
      status: 429,
      headers: { "retry-after": "5" },
    }),
);
const limitErr = await limitProvider
  .completeDetailed({ system: "s", user: "u" })
  .then(() => null)
  .catch((e) => e);
check("a 429 raises a typed rate-limit error", limitErr instanceof GroqRateLimitError);
check("retry-after is carried on the error", limitErr.retryAfterMs === 5000);

const serverErr = await groqWith(async () => new Response("boom", { status: 503 }))
  .completeDetailed({ system: "s", user: "u" })
  .then(() => null)
  .catch((e) => e);
check("a 5xx raises a typed server error", serverErr instanceof GroqServerError);
check("a server error is retryable", serverErr.retryable === true);

const truncated = groqWith(
  async () =>
    new Response(
      JSON.stringify({
        model: "openai/gpt-oss-20b",
        choices: [{ message: { content: '{"minCgpa": 7' }, finish_reason: "length" }],
        usage: { prompt_tokens: 10, completion_tokens: 1200, total_tokens: 1210 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
);
const truncatedResult = await truncated.completeDetailed({ system: "s", user: "u" });
check(
  "a truncated completion is flagged rather than parsed",
  truncatedResult.truncated === true,
);

const emptyErr = await groqWith(
  async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
)
  .completeDetailed({ system: "s", user: "u" })
  .then(() => null)
  .catch((e) => e);
check("an empty completion is an error, not an empty result", emptyErr !== null);

/* --- the request Groq actually receives --- */
let captured: { url: string; body: Record<string, unknown> } | null = null;
const capturing = groqWith(async (...args: unknown[]) => {
  const [url, init] = args as [string, RequestInit];
  captured = { url, body: JSON.parse(String(init.body)) };
  return chatResponse("{}");
});
await capturing.completeDetailed({ system: "sys", user: "usr", maxTokens: 99999 });

check(
  "the request goes to Groq's chat-completions endpoint",
  captured!.url === "https://api.groq.com/openai/v1/chat/completions",
  captured!.url,
);
check(
  "the configured free model is requested",
  captured!.body.model === "openai/gpt-oss-20b",
);
check(
  "structured JSON output is requested",
  JSON.stringify(captured!.body.response_format) === '{"type":"json_object"}',
);
check(
  "temperature is 0 so extraction is deterministic",
  captured!.body.temperature === 0,
);
check(
  "the per-job token ceiling caps an oversized request",
  captured!.body.max_tokens === 1200,
  String(captured!.body.max_tokens),
);

/* --- budget integration through the enhancer --- */
const meteringTracker = new MemoryBudgetTracker();

// Phrased so the rules extractor finds no CGPA ("cgpa"/"gpa" never appear),
// leaving a real gap for the model to fill. Using a description the rules
// already parse would prove nothing: the enhancer would correctly decline to
// overwrite it.
const GAP_DESCRIPTION = [
  "About the role",
  "We are hiring platform interns for a six month placement.",
  "",
  "Eligibility",
  "Applicants should hold a cumulative grade point average of at least 7.2 out of 10,",
  "and be available to start in the summer.",
].join("\n");

const meteredProvider = groqWith(async () =>
  chatResponse(
    '{"minCgpa":{"value":7.2,"snippet":"cumulative grade point average of at least 7.2"}}',
  ),
);

const meteredIntel = runRulesExtraction(
  input({ descriptionText: GAP_DESCRIPTION, opportunityId: "metered" }),
);

check(
  "the rules extractor leaves this CGPA unparsed, so it is a real gap",
  meteredIntel.eligibility.minCgpa.value === null,
  String(meteredIntel.eligibility.minCgpa.value),
);

const metered = await enhanceWithLlm(meteredIntel, {
  provider: meteredProvider,
  budget: meteringTracker,
});

check(
  "a grounded Groq value is accepted",
  metered.intelligence.eligibility.minCgpa.value === 7.2,
  String(metered.intelligence.eligibility.minCgpa.value),
);
check("the accepted value is attributed to the llm", metered.intelligence.eligibility.minCgpa.method === "llm");
check("usage flows back to the caller", metered.usage?.totalTokens === 150);
check(
  "the call is metered against the budget",
  (await meteringTracker.status()).requestsUsed === 1,
);

const rejectedTracker = new MemoryBudgetTracker();
await enhanceWithLlm(meteredIntel, {
  provider: groqWith(async () => chatResponse("not json at all")),
  budget: rejectedTracker,
  maxAttempts: 1,
});
check(
  "a malformed response is still metered — it cost tokens",
  (await rejectedTracker.status()).requestsUsed === 1,
);
check(
  "and is logged as rejected rather than ok",
  rejectedTracker.recentRequests()[0]?.status === "rejected",
);

check(
  "the LLM never overwrites a value the rules extractor proved",
  JSON.stringify(overwrite.intelligence.eligibility.gradBatches.value) ===
    JSON.stringify([2026]),
  JSON.stringify(overwrite.intelligence.eligibility.gradBatches.value),
);

}

/* ========================================================================== */
section("Validation");

const good = runRulesExtraction(input());
check("a clean record has no validation problems", validateIntelligence(good).length === 0);

check(
  "a missing application URL is caught",
  validateIntelligence({ ...good, applicationUrl: "" }).some((p) =>
    p.includes("application URL"),
  ),
);
check(
  "paid-with-no-figures is caught",
  validateIntelligence({
    ...good,
    compensation: { ...good.compensation, kind: "paid" },
  }).some((p) => p.includes("paid with no figures")),
);
check(
  "an inferred skill mislabelled as required is caught",
  validateIntelligence({
    ...good,
    inferredSkills: [
      {
        skillId: "react",
        name: "React",
        category: "frontend",
        requirement: "REQUIRED",
        matchedTerm: null,
        snippet: null,
        confidence: 0.4,
        method: "inference",
      },
    ],
  }).some((p) => p.includes("not marked INFERRED")),
);
check(
  "a value without evidence is caught",
  validateIntelligence({
    ...good,
    eligibility: {
      ...good.eligibility,
      minCgpa: {
        value: 8,
        snippet: null,
        confidence: 0.9,
        method: "pattern",
        assertion: "explicit",
      },
    },
  }).some((p) => p.includes("no supporting evidence")),
);

/* ========================================================================== */
section("Pipeline — persistence, idempotency, reprocessing");

async function runPipelineTests() {
  const store = new MemoryIntelligenceStore();

  const first = await processListing(
    input({ descriptionText: "Eligibility: 2027 batch. Minimum 7.5 CGPA." }),
    { store, rulesOnly: true },
  );
  check("a listing is extracted and persisted", first.outcome === "extracted");

  const stored = await store.get("opp-1");
  check("the record is retrievable", stored !== null);
  check(
    "persisted evidence survives the round trip",
    stored?.eligibility.gradBatches.snippet !== null,
  );

  const second = await processListing(
    input({ descriptionText: "Eligibility: 2027 batch. Minimum 7.5 CGPA." }),
    { store, rulesOnly: true },
  );
  check(
    "re-running on an unchanged description is a no-op",
    second.outcome === "skipped-unchanged",
    second.outcome,
  );

  const changed = await processListing(
    input({ descriptionText: "Eligibility: 2028 batch. Minimum 8.0 CGPA." }),
    { store, rulesOnly: true },
  );
  check(
    "a changed description triggers re-extraction",
    changed.outcome === "extracted",
  );
  check(
    "the new value replaces the old",
    JSON.stringify((await store.get("opp-1"))?.eligibility.gradBatches.value) ===
      JSON.stringify([2028]),
  );

  const forced = await processListing(
    input({ descriptionText: "Eligibility: 2028 batch. Minimum 8.0 CGPA." }),
    { store, rulesOnly: true, force: true },
  );
  check("force re-extracts regardless", forced.outcome === "extracted");

  // Reprocessing when extraction logic changes.
  const stale = await store.get("opp-1");
  await store.save({ ...stale!, extractionVersion: EXTRACTION_VERSION - 1 });

  const needing = await store.findNeedingExtraction(EXTRACTION_VERSION);
  check(
    "rows below the current extraction version are found for reprocessing",
    needing.includes("opp-1"),
  );

  const reprocessed = await processListing(
    input({ descriptionText: "Eligibility: 2028 batch. Minimum 8.0 CGPA." }),
    { store, rulesOnly: true },
  );
  check(
    "a version bump forces re-extraction even with an unchanged description",
    reprocessed.outcome === "extracted",
    reprocessed.outcome,
  );
  check(
    "the reprocessed row is back at the current version",
    (await store.get("opp-1"))?.extractionVersion === EXTRACTION_VERSION,
  );

  /* ---- review queue ---- */
  const reviewStore = new MemoryIntelligenceStore();
  const lowConfidence = await processListing(
    input({ opportunityId: "opp-low", descriptionText: "Hiring." }),
    { store: reviewStore, rulesOnly: true },
  );
  check(
    "a low-confidence extraction is routed to review",
    lowConfidence.queuedForReview,
    `status=${lowConfidence.status} confidence=${lowConfidence.confidence}`,
  );

  const queue = await reviewStore.listReviewQueue();
  check("the review queue holds the item", queue.length === 1);
  check("the review item explains why", (queue[0]?.reason ?? "").length > 0);

  await reviewStore.resolveReview("opp-low");
  check(
    "resolving removes it from the queue",
    (await reviewStore.listReviewQueue()).length === 0,
  );

  /* ---- failure isolation ---- */
  const batchStore = new MemoryIntelligenceStore();
  const batch = await processBatch(
    [
      input({ opportunityId: "a", descriptionText: "Eligibility: 2027 batch." }),
      input({ opportunityId: "b", descriptionText: "Minimum 8 CGPA required." }),
      input({ opportunityId: "c", descriptionText: null }),
    ],
    { store: batchStore, rulesOnly: true },
  );
  check("a batch processes every listing", batch.processed === 3);
  check("no listing in the batch failed", batch.failed === 0, JSON.stringify(batch.results.map((r) => r.outcome)));

  /* ---- pagination and filtering ---- */
  const pageStore = new MemoryIntelligenceStore();
  for (let i = 0; i < 12; i++) {
    await processListing(
      input({
        opportunityId: `p-${i}`,
        descriptionText: "Requirements:\n- Must have strong React experience\n- 2027 batch",
      }),
      { store: pageStore, rulesOnly: true },
    );
  }

  const page = await pageStore.list({ limit: 5, offset: 0 });
  check("pagination limits the page", page.items.length === 5);
  check("pagination reports the full total", page.total === 12);

  const second5 = await pageStore.list({ limit: 5, offset: 5 });
  check(
    "offset returns a different page",
    second5.items[0]?.opportunityId !== page.items[0]?.opportunityId,
  );

  const bySkill = await pageStore.list({ requiredSkillIds: ["react"] });
  check("filtering by required skill works", bySkill.total === 12, String(bySkill.total));

  const byMissingSkill = await pageStore.list({ requiredSkillIds: ["kubernetes"] });
  check("filtering by an absent skill returns nothing", byMissingSkill.total === 0);

  const salaryFiltered = await pageStore.list({ minMonthlyInr: 10000 });
  check(
    "a salary floor excludes listings with no disclosed figure",
    salaryFiltered.total === 0,
    String(salaryFiltered.total),
  );

  const stats = await pageStore.stats();
  check("stats report totals", stats.total === 12);
  check("stats report field coverage", (stats.fieldCoverage.gradBatches ?? 0) > 0);
  check("stats report average confidence", stats.averageConfidence > 0);
}

/* ========================================================================== */
section("End-to-end on a realistic description");

const REAL = `About the role
We are looking for a Software Engineering Intern to join our platform team.

Responsibilities:
- Build and ship features in our React and TypeScript codebase
- Write tests and documentation for your work
- Participate in code review

Requirements:
- Pursuing a B.Tech in CSE or IT
- Graduating in the 2027 batch
- Minimum CGPA of 7.5
- No active backlogs
- Strong knowledge of data structures and algorithms

Preferred qualifications:
- Familiarity with Docker
- Exposure to PostgreSQL

Compensation: Stipend of ₹60,000 per month.
Duration: 6 months

To apply:
Please submit your resume and a link to your GitHub profile.
Application deadline: 20 March 2027`;

async function main() {
await runLlmTests();
await runPipelineTests();

const full = runRulesExtraction(
  input({
    descriptionText: REAL,
    title: "Software Engineering Intern",
    source: { location: "Bengaluru, India" },
  }),
);

check("batch extracted", JSON.stringify(full.eligibility.gradBatches.value) === JSON.stringify([2027]));
check("CGPA extracted", full.eligibility.minCgpa.value === 7.5);
check("backlogs extracted", full.eligibility.maxBacklogs.value === 0);
check("degree extracted", (full.eligibility.degrees.value ?? []).includes("B.Tech"));
check("branch extracted", (full.eligibility.branches.value ?? []).includes("CSE"));
check("duration extracted", full.durationMonths.value === 6);
check(
  "deadline extracted",
  (full.deadline.value ?? "").startsWith("2027-03-20"),
  String(full.deadline.value),
);
check(
  "stipend extracted and normalised",
  full.compensation.min === 60000 && full.compensation.monthlyInrMin === 60000,
  `${full.compensation.min} / ${full.compensation.monthlyInrMin}`,
);
check(
  "responsibilities extracted as a list",
  (full.responsibilities.value ?? []).length === 3,
  String((full.responsibilities.value ?? []).length),
);
check(
  "documents extracted",
  (full.requiredDocuments.value ?? []).includes("Resume/CV"),
  JSON.stringify(full.requiredDocuments.value),
);
check(
  "required skills include those in the requirements block",
  full.requiredSkills.some((s) => s.skillId === "dsa"),
  full.requiredSkills.map((s) => s.name).join(", "),
);
check(
  "preferred skills come from the preferred block",
  full.preferredSkills.some((s) => s.skillId === "docker") &&
    full.preferredSkills.some((s) => s.skillId === "postgresql"),
  full.preferredSkills.map((s) => s.name).join(", "),
);
check(
  "a preferred skill is never also required",
  !full.requiredSkills.some((s) => s.skillId === "docker"),
);
check("confidence is meaningful", full.overallConfidence > 0.7, String(full.overallConfidence));
check("status is complete", full.status === "COMPLETE", full.status);
check(
  "every explicit populated field carries evidence",
  [
    full.eligibility.gradBatches,
    full.eligibility.minCgpa,
    full.eligibility.maxBacklogs,
    full.durationMonths,
    full.deadline,
  ].every((f) => f.value === null || f.snippet !== null),
);

const realEligible = evaluateEligibility(full, {
  gradYear: 2027,
  cgpa: 8.0,
  backlogs: 0,
  degree: "B.Tech",
  branch: "CSE",
});
check("a matching candidate is eligible", realEligible.verdict === "ELIGIBLE", realEligible.verdict);
check("every check is explained", realEligible.checks.every((c) => c.reason.length > 0));

/* ---------------------------------------------------------------------- */
section("Recommendations");

/**
 * Wraps an extracted intelligence record in the minimum catalog job the
 * ranker reads, so these exercise the real engine rather than a mock of it.
 */
const asJob = (
  id: string,
  intelligence: typeof full,
  patch: Partial<CatalogJob> = {},
): CatalogJob =>
  ({
    id,
    slug: id,
    title: "Software Engineering Intern",
    companyId: "c1",
    companyName: "Example",
    companySlug: "example",
    companyMark: "EX",
    type: "INTERNSHIP",
    roleCategory: "ENGINEERING",
    location: "Bengaluru, India",
    city: null,
    country: null,
    mode: "REMOTE",
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    salaryPeriod: null,
    salaryRaw: null,
    skills: [],
    deadline: null,
    postedAt: null,
    experienceLevel: "NONE",
    gradBatches: [],
    degrees: [],
    branches: [],
    descriptionText: null,
    descriptionHtml: null,
    applicationUrl: "https://example.com/apply",
    lifecycle: "ACTIVE",
    lastSeenAt: new Date().toISOString(),
    lastVerifiedAt: new Date().toISOString(),
    closedAt: null,
    contentHash: null,
    sources: [],
    intelligence,
    intelligenceStatus: "COMPLETE",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...patch,
  }) as CatalogJob;

const matchingProfile = {
  gradYear: 2027,
  cgpa: 8.0,
  backlogs: 0,
  degree: "B.Tech",
  branch: "CSE",
  skills: ["Python"],
  preferredModes: ["REMOTE"],
  preferredTypes: ["INTERNSHIP"],
  preferredLocations: ["Bengaluru"],
};

const ranked = recommend([asJob("job-match", full)], matchingProfile);

check(
  "an eligible, matching job is recommended",
  ranked.items.length === 1,
  `${ranked.items.length} returned`,
);
check(
  "it is recommended with stated reasons",
  (ranked.items[0]?.reasons.length ?? 0) > 0,
  ranked.items[0]?.reasons.map((r) => r.label).join(" · "),
);
check(
  "every reason names something concrete",
  (ranked.items[0]?.reasons ?? []).every((r) => r.label.length > 10),
);
check(
  "no score is exposed on the reasons themselves",
  (ranked.items[0]?.reasons ?? []).every(
    (r) => !/\d+\s*%/.test(r.label),
  ),
  "no fabricated match percentage",
);

/**
 * The separation this whole design exists to protect: a candidate who fails
 * a *stated* requirement is removed from recommendations with the blocker
 * named — not quietly ranked lower, which would still imply the role is
 * open to them.
 */
const blockedProfile = { ...matchingProfile, gradYear: 2024, cgpa: 5.0 };
const blocked = recommend([asJob("job-blocked", full)], blockedProfile);

check(
  "a disqualified candidate gets no recommendation",
  blocked.items.length === 0,
);
check(
  "the job is reported as excluded, not silently dropped",
  blocked.excluded.length === 1,
);
check(
  "the exclusion says which requirement failed",
  (blocked.excluded[0]?.because.length ?? 0) > 0,
  blocked.excluded[0]?.because,
);

/**
 * Unknown eligibility is not a disqualifier. An employer who stated nothing
 * has not rejected anyone, so the job stays — with its verdict unresolved
 * rather than upgraded to a pass.
 */
const unknownIntel = runRulesExtraction(
  input({ descriptionText: "We are hiring a Python engineer. Remote." }),
);
const unknown = recommend([asJob("job-unknown", unknownIntel)], {
  skills: ["Python"],
  preferredModes: ["REMOTE"],
});

check(
  "a job with no stated requirements is still recommended",
  unknown.items.length === 1,
);
check(
  "its eligibility is not reported as confirmed",
  unknown.items[0]?.eligibility?.verdict !== "ELIGIBLE",
  unknown.items[0]?.eligibility?.verdict,
);

check(
  "a job with nothing in common is left out entirely",
  recommend([asJob("job-nothing", unknownIntel)], { skills: ["Welding"] }).items
    .length === 0,
  "recommended must not mean any job at all",
);

const emptyProfile = recommend([asJob("job-any", full)], {});
check(
  "an empty profile is reported as empty rather than guessed at",
  emptyProfile.profileIsEmpty === true,
);
}

/* ========================================================================== */

main()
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
