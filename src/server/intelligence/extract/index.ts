import { createHash } from "node:crypto";

import { extractCompensation } from "@/server/intelligence/extract/compensation";
import { extractEligibility } from "@/server/intelligence/extract/eligibility";
import {
  extractDeadline,
  extractDocuments,
  extractDuration,
  extractEmploymentType,
  extractQualifications,
  extractResponsibilities,
  extractWorkMode,
} from "@/server/intelligence/extract/fields";
import { extractSkills } from "@/server/intelligence/extract/skills";
import {
  meanConfidence,
  splitSections,
} from "@/server/intelligence/extract/support";
import {
  isKnown,
  unknownField,
  type Evidence,
  type JobIntelligence,
} from "@/server/intelligence/types";

/**
 * Rules-based extraction.
 *
 * This is the primary path and it is deterministic, offline and always
 * available. The LLM enhancer (see `../llm/`) is strictly optional and only
 * fills gaps this leaves — so an LLM outage degrades coverage, never
 * availability, and never blocks ingestion.
 */

/**
 * Bumped whenever extraction logic changes in a way that would produce
 * different output for the same input. Rows below this version are
 * reprocessed; rows at this version with an unchanged description are not.
 */
export const EXTRACTION_VERSION = 4;

/** Below this, a listing goes to the review queue rather than straight to search. */
export const REVIEW_CONFIDENCE_THRESHOLD = 0.45;

export interface ExtractionInput {
  opportunityId: string;
  title: string;
  descriptionText: string | null;
  descriptionHtml?: string | null;
  applicationUrl: string;
  /** Structured fields the source API already gave us. */
  source?: {
    skills?: string[];
    salaryMin?: number | null;
    salaryMax?: number | null;
    salaryCurrency?: string | null;
    salaryPeriod?: string | null;
    salaryRaw?: string | null;
    workMode?: string | null;
    employmentType?: string | null;
    location?: string | null;
    deadline?: string | null;
  };
}

export function hashDescription(description: string | null): string {
  return createHash("sha256")
    .update(description ?? "")
    .digest("hex")
    .slice(0, 32);
}

export function runRulesExtraction(input: ExtractionInput): JobIntelligence {
  const description = input.descriptionText ?? "";
  const sections = splitSections(description);
  const warnings: string[] = [];

  if (!description.trim()) {
    warnings.push(
      "No description text; only the source's structured fields were available",
    );
  }

  /* ------------------------------- skills ------------------------------- */
  const skills = extractSkills({
    description,
    sections,
    title: input.title,
    sourceSkills: input.source?.skills,
  });
  warnings.push(...skills.warnings);

  /* ---------------------------- eligibility ----------------------------- */
  const eligibility = extractEligibility(description);

  /* --------------------------- compensation ----------------------------- */
  const { compensation, evidence: compensationEvidence } = extractCompensation({
    description,
    rawText: input.source?.salaryRaw ?? null,
    structured: {
      min: input.source?.salaryMin ?? null,
      max: input.source?.salaryMax ?? null,
      currency: input.source?.salaryCurrency ?? null,
      period: input.source?.salaryPeriod ?? null,
    },
  });

  /* ------------------------------ scalars ------------------------------- */
  const responsibilities = extractResponsibilities(sections);
  const qualifications = extractQualifications(sections);
  const requiredDocuments = extractDocuments(description, sections);
  const durationMonths = extractDuration(description);
  const employmentType = extractEmploymentType(
    description,
    input.source?.employmentType,
  );
  const workMode = extractWorkMode(description, input.source?.workMode);

  // A source-supplied deadline is authoritative; prose is the fallback.
  const deadline: Evidence<string> = input.source?.deadline
    ? {
        value: input.source.deadline,
        snippet: null,
        offset: null,
        confidence: 0.95,
        method: "source-field",
        assertion: "explicit",
        note: "Supplied by the source API",
      }
    : extractDeadline(description);

  const location: Evidence<string> = input.source?.location
    ? {
        value: input.source.location,
        snippet: null,
        offset: null,
        confidence: 0.9,
        method: "source-field",
        assertion: "explicit",
        note: "Supplied by the source API",
      }
    : unknownField<string>("source-field", "No location supplied");

  /* --------------------------- bookkeeping ------------------------------ */
  const scalarFields: Evidence<unknown>[] = [
    eligibility.gradBatches,
    eligibility.minCgpa,
    eligibility.maxBacklogs,
    eligibility.degrees,
    eligibility.branches,
    eligibility.minExperienceYears,
    responsibilities,
    qualifications,
    requiredDocuments,
    durationMonths,
    deadline,
    employmentType,
    workMode,
    location,
    compensationEvidence,
  ];

  const unknownFields = [
    ["gradBatches", eligibility.gradBatches],
    ["minCgpa", eligibility.minCgpa],
    ["maxBacklogs", eligibility.maxBacklogs],
    ["degrees", eligibility.degrees],
    ["branches", eligibility.branches],
    ["minExperienceYears", eligibility.minExperienceYears],
    ["responsibilities", responsibilities],
    ["qualifications", qualifications],
    ["requiredDocuments", requiredDocuments],
    ["durationMonths", durationMonths],
    ["deadline", deadline],
    ["employmentType", employmentType],
    ["workMode", workMode],
    ["location", location],
  ]
    .filter(([, field]) => !isKnown(field as Evidence<unknown>))
    .map(([key]) => key as string);

  if (compensation.kind === "undisclosed") unknownFields.push("compensation");

  const overallConfidence = meanConfidence(scalarFields);

  const status: JobIntelligence["status"] =
    overallConfidence < REVIEW_CONFIDENCE_THRESHOLD
      ? "NEEDS_REVIEW"
      : unknownFields.length > 8
        ? "PARTIAL"
        : "COMPLETE";

  return {
    opportunityId: input.opportunityId,
    extractionVersion: EXTRACTION_VERSION,
    status,

    sourceDescription: input.descriptionText,
    descriptionHash: hashDescription(input.descriptionText),

    requiredSkills: skills.required,
    preferredSkills: skills.preferred,
    inferredSkills: skills.inferred,

    responsibilities,
    qualifications,
    requiredDocuments,

    eligibility,

    employmentType,
    workMode,
    location,
    durationMonths,
    deadline,

    compensation,
    compensationEvidence,

    applicationUrl: input.applicationUrl,

    unknownFields,
    overallConfidence,
    warnings,

    extractedAt: new Date().toISOString(),
    pipeline: ["rules"],
  };
}

export { splitSections };
