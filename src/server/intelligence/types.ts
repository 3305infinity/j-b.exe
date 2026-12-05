/**
 * Job intelligence — the contract.
 *
 * The governing rule of this whole layer: **a value without evidence is not a
 * value.** Every extracted field carries the snippet it came from, how it was
 * obtained, how confident we are, and — critically — whether the employer
 * actually said it or we inferred it.
 *
 * Inferred information is never merged into explicit requirements. A reader
 * of this data can always tell "the employer requires React" from "this looks
 * like a React job".
 */

/** How a value was obtained. Ordered loosely by trustworthiness. */
export type ExtractionMethod =
  | "source-field" // The source API gave it to us as structured data.
  | "pattern" // A regex/rule matched explicit text in the description.
  | "taxonomy" // A known skill term was found in the description.
  | "llm" // A language model proposed it from the description.
  | "inference"; // Derived from other fields, e.g. role category.

/**
 * Whether the employer stated this, or we worked it out.
 *
 * `inferred` values are suggestions. They must never be rendered as
 * requirements, and the eligibility engine never disqualifies anyone on one.
 */
export type Assertion = "explicit" | "inferred";

/**
 * A single extracted value with its provenance.
 *
 * `value` is `null` when the field was looked for and not found — which is
 * different from the field never having been attempted.
 */
export interface Evidence<T> {
  value: T | null;
  /**
   * Verbatim snippet from the job description that supports `value`.
   * Null for `source-field` values, which come from structured API data
   * rather than prose.
   */
  snippet: string | null;
  /** Character offset of `snippet` in the description, when known. */
  offset?: number | null;
  /** 0..1. Calibrated per extractor; see each extractor's notes. */
  confidence: number;
  method: ExtractionMethod;
  assertion: Assertion;
  /** Short human explanation, shown in the API and the review queue. */
  note?: string;
}

/** A field that was never populated — looked for, not found. */
export function unknownField<T>(
  method: ExtractionMethod = "pattern",
  note = "Not stated in the source",
): Evidence<T> {
  return {
    value: null,
    snippet: null,
    confidence: 0,
    method,
    assertion: "explicit",
    note,
  };
}

export function isKnown<T>(field: Evidence<T>): boolean {
  return field.value !== null && field.value !== undefined;
}

/* -------------------------------------------------------------------------- */
/*                                   Skills                                   */
/* -------------------------------------------------------------------------- */

export type SkillRequirement = "REQUIRED" | "PREFERRED" | "INFERRED";

export interface ExtractedSkill {
  /** Canonical skill id from the taxonomy, e.g. "javascript". */
  skillId: string;
  /** Canonical display name, e.g. "JavaScript". */
  name: string;
  category: string;
  /**
   * REQUIRED and PREFERRED come from the employer's own words.
   * INFERRED is ours, and is advisory only.
   */
  requirement: SkillRequirement;
  /** The alias actually found in the text, e.g. "JS". */
  matchedTerm: string | null;
  snippet: string | null;
  confidence: number;
  method: ExtractionMethod;
}

/* -------------------------------------------------------------------------- */
/*                                Compensation                                */
/* -------------------------------------------------------------------------- */

/**
 * Undisclosed and unpaid are different states and must never collapse.
 *
 *  - `undisclosed` — the employer said nothing about pay.
 *  - `unpaid`      — the employer explicitly said it is unpaid.
 */
export type CompensationKind =
  | "paid"
  | "unpaid"
  | "undisclosed"
  | "performance-based";

export type SalaryPeriod = "hour" | "day" | "week" | "month" | "year";

export interface NormalizedCompensation {
  kind: CompensationKind;
  /** The source's own wording, preserved exactly. */
  rawText: string | null;
  currency: string | null;
  period: SalaryPeriod | null;
  min: number | null;
  max: number | null;
  /**
   * Monthly INR equivalent, for cross-listing comparison only.
   *
   * Approximate by construction: it applies a static FX rate (see
   * `currency.ts`) and annual-to-monthly division. Never present this as the
   * employer's stated figure — `rawText` is the truth.
   */
  monthlyInrMin: number | null;
  monthlyInrMax: number | null;
  /** Null when no conversion was applied. */
  conversionRate: number | null;
  /** The date the FX table was captured. Lets a stale rate be spotted. */
  conversionRateDate: string | null;
  /** True when a currency conversion or period change was applied. */
  isApproximate: boolean;
}

/* -------------------------------------------------------------------------- */
/*                                Eligibility                                 */
/* -------------------------------------------------------------------------- */

export interface EligibilityCriteria {
  gradBatches: Evidence<number[]>;
  minCgpa: Evidence<number>;
  /** Maximum backlogs permitted. 0 means "no backlogs allowed". */
  maxBacklogs: Evidence<number>;
  degrees: Evidence<string[]>;
  branches: Evidence<string[]>;
  /** Minimum years of experience. */
  minExperienceYears: Evidence<number>;
  maxExperienceYears: Evidence<number>;
}

/* -------------------------------------------------------------------------- */
/*                             The intelligence record                        */
/* -------------------------------------------------------------------------- */

export type ExtractionStatus =
  | "PENDING"
  | "PROCESSING"
  | "COMPLETE"
  | "PARTIAL"
  | "FAILED"
  | "NEEDS_REVIEW";

export interface JobIntelligence {
  opportunityId: string;
  /** Bumped when extraction logic changes; drives reprocessing. */
  extractionVersion: number;
  status: ExtractionStatus;

  /** The untouched description the extraction ran against. */
  sourceDescription: string | null;
  /** Hash of the description, so re-extraction can be skipped when unchanged. */
  descriptionHash: string | null;

  /* --- what the employer requires --- */
  requiredSkills: ExtractedSkill[];
  preferredSkills: ExtractedSkill[];
  /** Advisory only. Never a requirement. */
  inferredSkills: ExtractedSkill[];

  responsibilities: Evidence<string[]>;
  qualifications: Evidence<string[]>;
  requiredDocuments: Evidence<string[]>;

  eligibility: EligibilityCriteria;

  employmentType: Evidence<string>;
  workMode: Evidence<"REMOTE" | "HYBRID" | "ONSITE">;
  location: Evidence<string>;
  /** Internship length in months. */
  durationMonths: Evidence<number>;
  deadline: Evidence<string>;

  compensation: NormalizedCompensation;
  /** Evidence backing the compensation figures. */
  compensationEvidence: Evidence<string>;

  /** Always the source's own URL. Never synthesised. */
  applicationUrl: string;

  /** Field keys that were looked for and not found. */
  unknownFields: string[];

  /** Mean confidence across populated explicit fields. */
  overallConfidence: number;
  /** Non-fatal problems during extraction. */
  warnings: string[];

  extractedAt: string;
  /** Which extractors ran: "rules", "llm", or both. */
  pipeline: string[];
}

/**
 * One attempt at extracting a job, recorded append-only.
 *
 * `JobIntelligence` holds the current state; this holds how it got there, so
 * re-extraction can replace the current row without destroying the record of
 * what earlier versions concluded.
 */
export interface ExtractionHistoryEntry {
  opportunityId: string;
  extractionVersion: number;
  status: ExtractionStatus;
  descriptionHash: string | null;
  overallConfidence: number;
  /** "extracted" | "skipped-unchanged" | "failed". */
  outcome: string;
  pipeline: string[];
  llmFilled: string[];
  populatedFields: string[];
  /** Why it ran: "new" | "description-changed" | "version-bump" | "forced". */
  trigger: string;
  error?: string | null;
  warnings: string[];
  durationMs: number | null;
  createdAt: string;
}

/** A listing whose extraction needs a human look. */
export interface ReviewItem {
  opportunityId: string;
  reason: string;
  confidence: number;
  createdAt: string;
  resolvedAt: string | null;
}
