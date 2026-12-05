/**
 * Extraction CLI.
 *
 *   npm run extract -- --demo              run the sample description
 *   npm run extract -- --file <path>       extract from a description file
 *   npm run extract -- --stats             coverage and review queue
 *   npm run extract -- --eligibility --grad-year 2027 --cgpa 8
 *
 * Uses the in-memory store by default, so this runs with no database. Add
 * --llm to let the optional model fill gaps (needs ANTHROPIC_API_KEY).
 */
import "dotenv/config";
import { readFileSync } from "node:fs";

import { evaluateEligibility } from "../src/server/intelligence/eligibility/engine";
import { EXTRACTION_VERSION } from "../src/server/intelligence/extract";
import { isLlmConfigured } from "../src/server/intelligence/llm/provider";
import { processListing } from "../src/server/intelligence/pipeline";
import { MemoryIntelligenceStore } from "../src/server/intelligence/store/memory-store";
import { isKnown, type Evidence } from "../src/server/intelligence/types";

const SAMPLE = `About the role
We are hiring a Software Engineering Intern for our platform team.

Responsibilities:
- Build features in our React and TypeScript codebase
- Write tests and documentation
- Take part in code review

Requirements:
- Pursuing a B.Tech in CSE or IT
- Graduating in the 2027 batch
- Minimum CGPA of 7.5
- No active backlogs
- Strong knowledge of data structures and algorithms

Preferred qualifications:
- Familiarity with Docker
- Exposure to PostgreSQL

Compensation: Stipend of INR 60,000 per month.
Duration: 6 months

To apply:
Submit your resume and a link to your GitHub profile.
Application deadline: 20 March 2027`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

function has(name: string): boolean {
  return process.argv.includes(name);
}

function show<T>(label: string, field: Evidence<T>) {
  const value = isKnown(field)
    ? JSON.stringify(field.value)
    : "\x1b[2mnot stated\x1b[0m";

  console.log(`  ${label.padEnd(20)} ${value}`);

  if (isKnown(field)) {
    console.log(
      `  ${" ".repeat(20)} \x1b[2m${field.method} · ${field.confidence} · ${field.assertion}\x1b[0m`,
    );
    if (field.snippet) {
      console.log(`  ${" ".repeat(20)} \x1b[2m"${field.snippet.slice(0, 80)}"\x1b[0m`);
    }
  } else if (field.note) {
    console.log(`  ${" ".repeat(20)} \x1b[2m${field.note}\x1b[0m`);
  }
}

async function main() {
  const store = new MemoryIntelligenceStore();

  const description = arg("--file")
    ? readFileSync(arg("--file")!, "utf-8")
    : SAMPLE;

  if (has("--stats")) {
    const stats = await store.stats();
    console.log("\nExtraction stats\n");
    console.log(`  version            ${EXTRACTION_VERSION}`);
    console.log(`  llm configured     ${isLlmConfigured()}`);
    console.log(`  total records      ${stats.total}`);
    console.log(`  needing review     ${stats.needingReview}`);
    return;
  }

  const result = await processListing(
    {
      opportunityId: "cli-1",
      title: "Software Engineering Intern",
      descriptionText: description,
      applicationUrl: "https://example.com/apply",
    },
    { store, rulesOnly: !has("--llm") },
  );

  const intel = (await store.get("cli-1"))!;

  console.log(`\nExtraction v${intel.extractionVersion} — ${result.outcome}`);
  console.log(
    `Status: ${intel.status} · confidence ${intel.overallConfidence} · pipeline [${intel.pipeline.join(", ")}]`,
  );
  if (result.llmSkippedReason) {
    console.log(`\x1b[2mLLM: ${result.llmSkippedReason}\x1b[0m`);
  }

  console.log("\nEligibility");
  show("graduation batch", intel.eligibility.gradBatches);
  show("minimum CGPA", intel.eligibility.minCgpa);
  show("max backlogs", intel.eligibility.maxBacklogs);
  show("degrees", intel.eligibility.degrees);
  show("branches", intel.eligibility.branches);
  show("min experience", intel.eligibility.minExperienceYears);

  console.log("\nRole");
  show("employment type", intel.employmentType);
  show("work mode", intel.workMode);
  show("duration (months)", intel.durationMonths);
  show("deadline", intel.deadline);
  show("documents", intel.requiredDocuments);
  show("responsibilities", intel.responsibilities);

  console.log("\nCompensation");
  const c = intel.compensation;
  console.log(`  kind                 ${c.kind}`);
  console.log(`  stated               ${c.rawText ?? "\x1b[2mnothing stated\x1b[0m"}`);
  console.log(
    `  parsed               ${c.min ?? "—"}–${c.max ?? "—"} ${c.currency ?? ""} per ${c.period ?? "—"}`,
  );
  console.log(
    `  monthly INR (est.)   ${c.monthlyInrMin ?? "—"}–${c.monthlyInrMax ?? "—"}` +
      (c.isApproximate ? "  \x1b[2m(approximate)\x1b[0m" : ""),
  );
  if (c.conversionRateDate) {
    console.log(`  rate date            ${c.conversionRateDate}`);
  }

  console.log("\nSkills");
  console.log(
    `  required   ${intel.requiredSkills.map((s) => s.name).join(", ") || "\x1b[2mnone\x1b[0m"}`,
  );
  console.log(
    `  preferred  ${intel.preferredSkills.map((s) => s.name).join(", ") || "\x1b[2mnone\x1b[0m"}`,
  );
  console.log(
    `  inferred   \x1b[2m${intel.inferredSkills.map((s) => s.name).join(", ") || "none"} (advisory, not requirements)\x1b[0m`,
  );

  if (intel.unknownFields.length > 0) {
    console.log(`\nNot stated by the employer: ${intel.unknownFields.join(", ")}`);
  }
  if (intel.warnings.length > 0) {
    console.log("\nWarnings");
    for (const w of intel.warnings) console.log(`  ${w}`);
  }

  if (has("--eligibility")) {
    const profile = {
      gradYear: arg("--grad-year") ? Number(arg("--grad-year")) : null,
      cgpa: arg("--cgpa") ? Number(arg("--cgpa")) : null,
      backlogs: arg("--backlogs") ? Number(arg("--backlogs")) : null,
      degree: arg("--degree") ?? null,
      branch: arg("--branch") ?? null,
    };

    const verdict = evaluateEligibility(intel, profile);
    console.log(`\nEligibility: ${verdict.verdict}`);
    console.log(`  ${verdict.summary}\n`);

    for (const check of verdict.checks) {
      const mark =
        check.outcome === "pass"
          ? "\x1b[32m✓\x1b[0m"
          : check.outcome === "fail"
            ? "\x1b[31m✗\x1b[0m"
            : check.outcome === "unknown"
              ? "\x1b[33m?\x1b[0m"
              : "\x1b[2m–\x1b[0m";
      console.log(`  ${mark} ${check.criterion.padEnd(20)} ${check.reason}`);
    }

    if (verdict.missingProfileFields.length > 0) {
      console.log(
        `\n  Fill in to get a definite answer: ${verdict.missingProfileFields.join(", ")}`,
      );
    }
  }

  console.log("");
}

main().catch((error) => {
  console.error("Extraction failed:", error);
  process.exit(1);
});
