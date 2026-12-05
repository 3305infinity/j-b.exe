/**
 * Runs extraction against REAL job descriptions pulled live from a public ATS.
 *
 *   npm run extract:live -- --source greenhouse --board vercel --limit 10
 *
 * This is the honest measure of the extractor. The offline suite uses curated
 * text; this uses whatever employers actually wrote, which is messier and is
 * where coverage gaps show up. It reports per-field coverage so the gaps are
 * visible rather than implied.
 */
import "dotenv/config";

import { createHttpClient } from "../src/server/ingestion/http";
import { getConnector } from "../src/server/ingestion/registry";
import {
  runRulesExtraction,
  type ExtractionInput,
} from "../src/server/intelligence/extract";
import { isKnown, type Evidence } from "../src/server/intelligence/types";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : (process.argv[i + 1] ?? fallback);
}

async function main() {
  const sourceId = arg("--source", "greenhouse");
  const board = arg("--board", "vercel");
  const limit = Number(arg("--limit", "10"));

  const connector = getConnector(sourceId);
  if (!connector) throw new Error(`Unknown source: ${sourceId}`);

  console.log(`\nFetching up to ${limit} live listings from ${sourceId}/${board}...`);

  const http = createHttpClient({ minIntervalMs: 1000 });
  const { jobs, warnings } = await connector.fetchJobs({
    board: { boardIdentifier: board },
    http,
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    limit,
  });

  for (const w of warnings.slice(0, 3)) console.log(`  warn: ${w}`);
  console.log(`Fetched ${jobs.length}.\n`);

  const coverage: Record<string, number> = {};
  const bump = (key: string, field: Evidence<unknown>) => {
    if (isKnown(field)) coverage[key] = (coverage[key] ?? 0) + 1;
  };

  let withDescription = 0;
  let totalConfidence = 0;
  let totalRequiredSkills = 0;
  let totalInferred = 0;

  for (const job of jobs) {
    const input: ExtractionInput = {
      opportunityId: job.externalId,
      title: job.title,
      descriptionText: job.descriptionText ?? null,
      applicationUrl: job.applicationUrl,
      source: {
        skills: job.skills,
        salaryMin: job.salary?.min ?? null,
        salaryMax: job.salary?.max ?? null,
        salaryCurrency: job.salary?.currency ?? null,
        salaryPeriod: job.salary?.period ?? null,
        salaryRaw: job.salary?.raw ?? null,
        workMode: job.workMode?.toUpperCase() ?? null,
        employmentType: job.employmentType ?? null,
        location: job.location ?? null,
        deadline: job.deadline ?? null,
      },
    };

    const intel = runRulesExtraction(input);

    if (job.descriptionText) withDescription++;
    totalConfidence += intel.overallConfidence;
    totalRequiredSkills += intel.requiredSkills.length;
    totalInferred += intel.inferredSkills.length;

    bump("gradBatches", intel.eligibility.gradBatches);
    bump("minCgpa", intel.eligibility.minCgpa);
    bump("maxBacklogs", intel.eligibility.maxBacklogs);
    bump("degrees", intel.eligibility.degrees);
    bump("branches", intel.eligibility.branches);
    bump("minExperience", intel.eligibility.minExperienceYears);
    bump("responsibilities", intel.responsibilities);
    bump("qualifications", intel.qualifications);
    bump("documents", intel.requiredDocuments);
    bump("duration", intel.durationMonths);
    bump("deadline", intel.deadline);
    bump("workMode", intel.workMode);
    if (intel.compensation.kind !== "undisclosed") {
      coverage.compensation = (coverage.compensation ?? 0) + 1;
    }
    if (intel.requiredSkills.length > 0) {
      coverage.requiredSkills = (coverage.requiredSkills ?? 0) + 1;
    }

    console.log(`\x1b[1m${job.title}\x1b[0m`);
    console.log(
      `  confidence ${intel.overallConfidence} · status ${intel.status} · ${job.descriptionText?.length ?? 0} chars`,
    );
    console.log(
      `  required: ${intel.requiredSkills.map((s) => s.name).join(", ") || "\x1b[2mnone\x1b[0m"}`,
    );
    console.log(
      `  preferred: ${intel.preferredSkills.map((s) => s.name).join(", ") || "\x1b[2mnone\x1b[0m"}`,
    );
    console.log(
      `  compensation: ${intel.compensation.kind}` +
        (intel.compensation.rawText
          ? ` — "${intel.compensation.rawText.slice(0, 70)}"`
          : ""),
    );
    const unknown = intel.unknownFields.slice(0, 6).join(", ");
    console.log(`  \x1b[2mnot stated: ${unknown}\x1b[0m\n`);
  }

  console.log("─".repeat(72));
  console.log(`\nField coverage across ${jobs.length} REAL listings`);
  console.log(`(${withDescription} had a description to read)\n`);

  const fields = [
    "requiredSkills",
    "responsibilities",
    "qualifications",
    "workMode",
    "compensation",
    "minExperience",
    "documents",
    "degrees",
    "branches",
    "duration",
    "gradBatches",
    "minCgpa",
    "maxBacklogs",
    "deadline",
  ];

  for (const field of fields) {
    const n = coverage[field] ?? 0;
    const pct = jobs.length > 0 ? Math.round((n / jobs.length) * 100) : 0;
    const bar = "█".repeat(Math.round(pct / 5)).padEnd(20, "·");
    console.log(`  ${field.padEnd(18)} ${bar} ${String(pct).padStart(3)}%  (${n}/${jobs.length})`);
  }

  console.log(
    `\n  average confidence  ${(totalConfidence / Math.max(1, jobs.length)).toFixed(3)}`,
  );
  console.log(`  required skills     ${totalRequiredSkills} total`);
  console.log(`  inferred skills     ${totalInferred} total (advisory only)`);
  console.log(
    "\n  Low coverage on CGPA, backlogs and graduation batch is EXPECTED:",
  );
  console.log(
    "  Western ATS postings do not state them. Those fields stay null rather",
  );
  console.log("  than being invented, which is the intended behaviour.\n");
}

main().catch((error) => {
  console.error("\nLive extraction failed:", error);
  process.exit(1);
});
