import {
  EXTRACTION_VERSION,
  REVIEW_CONFIDENCE_THRESHOLD,
  hashDescription,
  runRulesExtraction,
  type ExtractionInput,
} from "@/server/intelligence/extract";
import { enhanceWithLlm } from "@/server/intelligence/llm/enhance";
import type { LlmProvider } from "@/server/intelligence/llm/provider";
import type { IntelligenceStore } from "@/server/intelligence/store/types";
import type { JobIntelligence } from "@/server/intelligence/types";

/** Every field key the extractor attempts, for history bookkeeping. */
const ALL_FIELD_KEYS = [
  "gradBatches",
  "minCgpa",
  "maxBacklogs",
  "degrees",
  "branches",
  "minExperienceYears",
  "responsibilities",
  "qualifications",
  "requiredDocuments",
  "durationMonths",
  "deadline",
  "employmentType",
  "workMode",
  "location",
  "compensation",
];

/**
 * The intelligence pipeline.
 *
 *   raw listing -> extraction -> normalisation -> validation -> persistence
 *
 * Two properties this is built around:
 *
 *  - **Idempotent.** Re-running on an unchanged description at the current
 *    extraction version is a no-op. Only a changed description or a bumped
 *    version does work, which is what makes reprocessing safe to run on a
 *    schedule.
 *
 *  - **Non-blocking.** The LLM step is optional and time-boxed. Ingestion
 *    never waits on it, and a provider outage reduces coverage rather than
 *    failing extraction.
 */

export interface ProcessOptions {
  store: IntelligenceStore;
  /** Skip the LLM entirely, regardless of configuration. */
  rulesOnly?: boolean;
  llmProvider?: LlmProvider;
  llmTimeoutMs?: number;
  /** Re-extract even when the description and version are unchanged. */
  force?: boolean;
  now?: () => string;
}

export type ProcessOutcome =
  | "extracted"
  | "skipped-unchanged"
  | "failed";

export interface ProcessResult {
  opportunityId: string;
  outcome: ProcessOutcome;
  status: JobIntelligence["status"];
  confidence: number;
  /** Fields the LLM contributed, if it ran. */
  llmFilled: string[];
  llmSkippedReason?: string;
  queuedForReview: boolean;
  error?: string;
  durationMs: number;
}

export async function processListing(
  input: ExtractionInput,
  options: ProcessOptions,
): Promise<ProcessResult> {
  const {
    store,
    rulesOnly = false,
    llmProvider,
    llmTimeoutMs,
    force = false,
    now = () => new Date().toISOString(),
  } = options;

  const started = Date.now();

  const base = {
    opportunityId: input.opportunityId,
    llmFilled: [] as string[],
    queuedForReview: false,
  };

  try {
    /* --- idempotency gate ---------------------------------------------- */
    const existing = await store.get(input.opportunityId);
    const incomingHash = hashDescription(input.descriptionText);

    /** Why this run is happening — recorded in the history row. */
    const trigger = !existing
      ? "new"
      : force
        ? "forced"
        : existing.extractionVersion !== EXTRACTION_VERSION
          ? "version-bump"
          : existing.descriptionHash !== incomingHash
            ? "description-changed"
            : "unchanged";

    if (
      !force &&
      existing &&
      existing.extractionVersion === EXTRACTION_VERSION &&
      existing.descriptionHash === incomingHash
    ) {
      await store.recordExtraction({
        opportunityId: input.opportunityId,
        extractionVersion: existing.extractionVersion,
        status: existing.status,
        descriptionHash: existing.descriptionHash,
        overallConfidence: existing.overallConfidence,
        outcome: "skipped-unchanged",
        pipeline: existing.pipeline,
        llmFilled: [],
        populatedFields: [],
        trigger,
        warnings: [],
        durationMs: Date.now() - started,
        createdAt: now(),
      });

      return {
        ...base,
        outcome: "skipped-unchanged",
        status: existing.status,
        confidence: existing.overallConfidence,
        durationMs: Date.now() - started,
      };
    }

    /* --- extraction ------------------------------------------------------ */
    let intelligence = runRulesExtraction(input);
    let llmSkippedReason: string | undefined;

    if (!rulesOnly) {
      const enhanced = await enhanceWithLlm(intelligence, {
        provider: llmProvider,
        timeoutMs: llmTimeoutMs,
      });
      intelligence = enhanced.intelligence;
      base.llmFilled = enhanced.filled;
      llmSkippedReason = enhanced.skippedReason;
    } else {
      llmSkippedReason = "rulesOnly requested";
    }

    intelligence.extractedAt = now();

    /* --- validation ------------------------------------------------------ */
    const problems = validateIntelligence(intelligence);
    if (problems.length > 0) {
      intelligence = {
        ...intelligence,
        warnings: [...intelligence.warnings, ...problems],
        status: "NEEDS_REVIEW",
      };
    }

    /* --- persistence ----------------------------------------------------- */
    await store.save(intelligence);

    await store.recordExtraction({
      opportunityId: input.opportunityId,
      extractionVersion: intelligence.extractionVersion,
      status: intelligence.status,
      descriptionHash: intelligence.descriptionHash,
      overallConfidence: intelligence.overallConfidence,
      outcome: "extracted",
      pipeline: intelligence.pipeline,
      llmFilled: base.llmFilled,
      // The inverse of unknownFields: what this attempt actually resolved.
      populatedFields: ALL_FIELD_KEYS.filter(
        (key) => !intelligence.unknownFields.includes(key),
      ),
      trigger,
      warnings: intelligence.warnings,
      durationMs: Date.now() - started,
      createdAt: now(),
    });

    /* --- review queue ---------------------------------------------------- */
    let queuedForReview = false;
    if (intelligence.status === "NEEDS_REVIEW") {
      await store.addToReviewQueue({
        opportunityId: input.opportunityId,
        reason:
          problems[0] ??
          `Overall confidence ${intelligence.overallConfidence} is below ${REVIEW_CONFIDENCE_THRESHOLD}`,
        confidence: intelligence.overallConfidence,
        createdAt: now(),
        resolvedAt: null,
      });
      queuedForReview = true;
    }

    return {
      ...base,
      outcome: "extracted",
      status: intelligence.status,
      confidence: intelligence.overallConfidence,
      llmSkippedReason,
      queuedForReview,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // Extraction failing must never take ingestion down with it, and the
    // failure must be recorded rather than vanishing.
    await store
      .recordExtraction({
        opportunityId: input.opportunityId,
        extractionVersion: EXTRACTION_VERSION,
        status: "FAILED",
        descriptionHash: null,
        overallConfidence: 0,
        outcome: "failed",
        pipeline: [],
        llmFilled: [],
        populatedFields: [],
        trigger: "error",
        error: message,
        warnings: [],
        durationMs: Date.now() - started,
        createdAt: now(),
      })
      .catch(() => undefined);

    return {
      ...base,
      outcome: "failed",
      status: "FAILED",
      confidence: 0,
      error: message,
      durationMs: Date.now() - started,
    };
  }
}

/**
 * Post-extraction sanity checks.
 *
 * These catch internally inconsistent output — the kind of thing a prompt
 * change or a regex edit can introduce — and route it to review rather than
 * letting it reach search.
 */
export function validateIntelligence(intel: JobIntelligence): string[] {
  const problems: string[] = [];

  if (!intel.applicationUrl) {
    problems.push("Missing application URL");
  }

  // The invariant the whole layer rests on.
  for (const skill of intel.inferredSkills) {
    if (skill.requirement !== "INFERRED") {
      problems.push(
        `Inferred skill "${skill.name}" is not marked INFERRED`,
      );
    }
  }

  const requiredIds = new Set(intel.requiredSkills.map((s) => s.skillId));
  for (const skill of intel.preferredSkills) {
    if (requiredIds.has(skill.skillId)) {
      problems.push(
        `Skill "${skill.name}" is both required and preferred`,
      );
    }
  }

  const comp = intel.compensation;
  if (comp.kind === "paid" && comp.min === null && comp.max === null) {
    problems.push("Compensation marked paid with no figures");
  }
  if (comp.kind === "unpaid" && (comp.min ?? 0) > 0) {
    problems.push("Compensation marked unpaid but carries a figure");
  }
  if (
    comp.min !== null &&
    comp.max !== null &&
    comp.min > comp.max
  ) {
    problems.push("Compensation minimum exceeds maximum");
  }
  if (comp.monthlyInrMin !== null && comp.conversionRateDate === null) {
    problems.push("Normalised compensation has no conversion-rate date");
  }

  const cgpa = intel.eligibility.minCgpa.value;
  if (cgpa !== null && (cgpa <= 0 || cgpa > 10)) {
    problems.push(`Implausible CGPA requirement: ${cgpa}`);
  }

  const batches = intel.eligibility.gradBatches.value;
  if (batches && batches.some((y) => y < 2018 || y > 2034)) {
    problems.push(`Implausible graduation year in ${batches.join(", ")}`);
  }

  // Every explicit value must be able to show its working.
  const explicitFields: [string, { value: unknown; snippet: string | null; method: string }][] =
    [
      ["gradBatches", intel.eligibility.gradBatches],
      ["minCgpa", intel.eligibility.minCgpa],
      ["maxBacklogs", intel.eligibility.maxBacklogs],
      ["deadline", intel.deadline],
    ];

  for (const [key, field] of explicitFields) {
    if (
      field.value !== null &&
      field.snippet === null &&
      field.method !== "source-field"
    ) {
      problems.push(`${key} has a value but no supporting evidence`);
    }
  }

  return problems;
}

export interface BatchResult {
  processed: number;
  extracted: number;
  skipped: number;
  failed: number;
  queuedForReview: number;
  results: ProcessResult[];
}

/** Processes many listings, isolating failures to the listing that caused them. */
export async function processBatch(
  inputs: ExtractionInput[],
  options: ProcessOptions,
): Promise<BatchResult> {
  const results: ProcessResult[] = [];

  for (const input of inputs) {
    results.push(await processListing(input, options));
  }

  return {
    processed: results.length,
    extracted: results.filter((r) => r.outcome === "extracted").length,
    skipped: results.filter((r) => r.outcome === "skipped-unchanged").length,
    failed: results.filter((r) => r.outcome === "failed").length,
    queuedForReview: results.filter((r) => r.queuedForReview).length,
    results,
  };
}

export { EXTRACTION_VERSION };
