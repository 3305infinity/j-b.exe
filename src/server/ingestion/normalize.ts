import { createHash } from "node:crypto";

import { resolveCountry } from "@/server/ingestion/country";
import { clean, companyKey, companyMark, slugify } from "@/server/ingestion/text";
import type { RawJob } from "@/server/ingestion/types";

/**
 * Turns a `RawJob` into the canonical shape the database stores.
 *
 * The governing rule: **an unknown field stays unknown.** Salary, deadline,
 * graduation batch, degree and branch are only ever populated from something
 * the source actually said. A wrong value here is worse than a missing one,
 * because it silently changes which listings a user's filters show them.
 */

export type OpportunityType =
  | "INTERNSHIP"
  | "FULL_TIME"
  | "PART_TIME"
  | "HACKATHON"
  | "BUILDATHON"
  | "COMPETITION"
  | "SCHOLARSHIP"
  | "FELLOWSHIP"
  | "RESEARCH"
  | "PROGRAM";

export type WorkMode = "REMOTE" | "HYBRID" | "ONSITE" | "UNKNOWN";
export type ExperienceLevel = "NONE" | "ENTRY" | "MID" | "UNKNOWN";
export type RoleCategory =
  | "ENGINEERING"
  | "DATA"
  | "DESIGN"
  | "PRODUCT"
  | "RESEARCH"
  | "BUSINESS"
  | "OTHER";

export interface NormalizedJob {
  slug: string;
  title: string;

  companyName: string;
  companySlug: string;
  companyMark: string;

  type: OpportunityType;
  roleCategory: RoleCategory;

  location: string | null;
  city: string | null;
  country: string | null;
  mode: WorkMode;

  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryRaw: string | null;

  skills: string[];

  deadline: string | null;
  postedAt: string | null;

  experienceLevel: ExperienceLevel;
  gradBatches: number[];
  degrees: string[];
  branches: string[];

  descriptionHtml: string | null;
  descriptionText: string | null;

  applicationUrl: string;
  externalId: string;
  externalUrl: string;

  /** Changes only when something a user would notice changes. */
  contentHash: string;
}

export interface ValidationFailure {
  reason: string;
  field?: string;
}

/* -------------------------------------------------------------------------- */
/*                               Classification                               */
/* -------------------------------------------------------------------------- */

/**
 * Classification runs on the employment type and title only — never the
 * description, where the word "internship" routinely appears in a full-time
 * posting's benefits section.
 */
const TYPE_PATTERNS: [OpportunityType, RegExp][] = [
  ["INTERNSHIP", /\b(intern|internship|industrial trainee|summer analyst)\b/i],
  ["PART_TIME", /\b(part[\s-]?time|contract|contractor|freelance|temporary|casual)\b/i],
  ["FULL_TIME", /\b(full[\s-]?time|permanent|regular|fulltime)\b/i],
  ["BUILDATHON", /\b(buildathon|shipathon|build sprint)\b/i],
  ["HACKATHON", /\b(hackathon|hack day|hackfest)\b/i],
  ["COMPETITION", /\b(competition|contest|challenge|datathon|ctf|olympiad)\b/i],
  ["SCHOLARSHIP", /\b(scholarship|bursary|tuition grant)\b/i],
  ["FELLOWSHIP", /\b(fellowship|fellow)\b/i],
  ["RESEARCH", /\b(research|postdoc|phd|assistantship|lab)\b/i],
  ["PROGRAM", /\b(programme|program|cohort|ambassador|apprenticeship|bootcamp)\b/i],
];

const CATEGORY_PATTERNS: [RoleCategory, RegExp][] = [
  ["DATA", /\b(data|machine learning|ml engineer|ai |analytics|scientist|nlp)\b/i],
  ["DESIGN", /\b(design(er)?|ux|ui|product design|graphic|brand)\b/i],
  ["PRODUCT", /\b(product manager|product owner|program manager|\bpm\b)\b/i],
  ["RESEARCH", /\b(research|scientist|postdoc|phd)\b/i],
  ["BUSINESS", /\b(sales|marketing|operations|finance|recruit|people|hr|legal|account|consultant|analyst|support|success)\b/i],
  ["ENGINEERING", /\b(engineer|developer|programmer|sde|swe|backend|frontend|full[\s-]?stack|devops|sre|security|qa|architect)\b/i],
];

const EXPERIENCE_PATTERNS: [ExperienceLevel, RegExp][] = [
  ["NONE", /\b(no (prior )?experience|fresher|graduate scheme|entry[\s-]?level intern)\b/i],
  ["MID", /\b(senior|staff|principal|lead|manager|[3-9]\+? years|[1-9]\d\+? years)\b/i],
  ["ENTRY", /\b(junior|entry[\s-]?level|associate|new grad|graduate|[0-2]\s*-\s*[1-3]\s*years)\b/i],
];

function matchFirst<T>(patterns: [T, RegExp][], haystack: string): T | null {
  for (const [value, pattern] of patterns) {
    if (pattern.test(haystack)) return value;
  }
  return null;
}

/**
 * Classify from the employment-type field and title.
 *
 * `defaultType` is the source's context — an ATS board is a board of
 * employment positions, so an unqualified posting there is a full-time role.
 * Sources that mix categories pass no default, and an unclassifiable posting
 * from one is rejected rather than mislabelled.
 */
export function classifyType(
  job: RawJob,
  defaultType?: OpportunityType,
): OpportunityType | null {
  const signal = [job.employmentType ?? "", job.title].join(" ");
  return matchFirst(TYPE_PATTERNS, signal) ?? defaultType ?? null;
}

export function classifyCategory(job: RawJob): RoleCategory {
  const signal = [job.title, job.department ?? ""].join(" ");
  return matchFirst(CATEGORY_PATTERNS, signal) ?? "OTHER";
}

export function classifyExperience(job: RawJob): ExperienceLevel {
  // Title and employment type only — description text is too noisy.
  const signal = [job.title, job.employmentType ?? ""].join(" ");
  return matchFirst(EXPERIENCE_PATTERNS, signal) ?? "UNKNOWN";
}

export function classifyMode(job: RawJob): WorkMode {
  if (job.workMode === "remote") return "REMOTE";
  if (job.workMode === "hybrid") return "HYBRID";
  if (job.workMode === "onsite") return "ONSITE";

  // Fall back to an explicit statement in the location string only.
  const location = job.location ?? "";
  if (/\bhybrid\b/i.test(location)) return "HYBRID";
  if (/\bremote\b|\bwork from home\b|\banywhere\b/i.test(location))
    return "REMOTE";

  // A location with no remote marker is NOT evidence of on-site work.
  return "UNKNOWN";
}

/* -------------------------------------------------------------------------- */
/*                                  Validation                                */
/* -------------------------------------------------------------------------- */

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** Rejects anything the pipeline cannot store honestly. */
export function validate(job: RawJob): ValidationFailure | null {
  if (!clean(job.externalId)) return { reason: "Missing externalId", field: "externalId" };
  if (!clean(job.title)) return { reason: "Missing title", field: "title" };
  if (!clean(job.companyName))
    return { reason: "Missing companyName", field: "companyName" };

  if (!job.applicationUrl || !isHttpUrl(job.applicationUrl)) {
    return {
      reason: "Missing or invalid applicationUrl",
      field: "applicationUrl",
    };
  }
  if (!job.externalUrl || !isHttpUrl(job.externalUrl)) {
    return { reason: "Missing or invalid externalUrl", field: "externalUrl" };
  }

  if (job.title.length > 300) {
    return { reason: "Title implausibly long", field: "title" };
  }

  const salary = job.salary;
  if (salary) {
    // A range with no period is unusable — we would not know what it means.
    if ((salary.min !== undefined || salary.max !== undefined) && !salary.period) {
      return { reason: "Salary figures without a period", field: "salary" };
    }
    if (
      salary.min !== undefined &&
      salary.max !== undefined &&
      salary.min > salary.max
    ) {
      return { reason: "Salary min exceeds max", field: "salary" };
    }
    if ((salary.min ?? 0) < 0 || (salary.max ?? 0) < 0) {
      return { reason: "Negative salary", field: "salary" };
    }
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/*                                Normalisation                               */
/* -------------------------------------------------------------------------- */

/**
 * A listing's identity for dedup purposes: company + title + location.
 *
 * Location is included because the same title at the same company in two
 * cities is genuinely two jobs.
 */
export function canonicalSlug(
  companyName: string,
  title: string,
  location?: string | null,
): string {
  const parts = [companyKey(companyName), title, location ?? ""]
    .map((p) => slugify(p, 60))
    .filter(Boolean);
  return parts.join("-").slice(0, 190);
}

/** Hash of the fields a user would notice changing. */
export function computeContentHash(job: NormalizedJob): string {
  const material = JSON.stringify([
    job.title,
    job.location,
    job.mode,
    job.salaryMin,
    job.salaryMax,
    job.salaryCurrency,
    job.salaryPeriod,
    job.deadline,
    job.applicationUrl,
    job.descriptionText?.slice(0, 4000) ?? null,
  ]);
  return createHash("sha256").update(material).digest("hex").slice(0, 32);
}

export interface NormalizeOptions {
  /** The source's contextual default type. See `classifyType`. */
  defaultType?: OpportunityType;
}

export function normalize(
  job: RawJob,
  options: NormalizeOptions = {},
): NormalizedJob | ValidationFailure {
  const failure = validate(job);
  if (failure) return failure;

  const type = classifyType(job, options.defaultType);
  if (!type) {
    // Better to drop a listing than to file it under a guessed type, which
    // would surface it to users filtering for something it is not.
    return {
      reason: "Could not classify opportunity type from title or employment type",
      field: "type",
    };
  }

  const companyName = clean(job.companyName)!;
  const title = clean(job.title)!;
  const location = clean(job.location) ?? null;

  const salary = job.salary;
  const hasSalary =
    salary !== undefined &&
    (salary.min !== undefined || salary.max !== undefined) &&
    Boolean(salary.period);

  const normalized: NormalizedJob = {
    slug: canonicalSlug(companyName, title, location),
    title,

    companyName,
    companySlug: slugify(companyKey(companyName), 80) || slugify(companyName, 80),
    companyMark: companyMark(companyName),

    type,
    roleCategory: classifyCategory(job),

    location,
    city: clean(job.city) ?? null,
    /**
     * The country, read from the location when the feed has no country
     * field — which is most of them. "Bengaluru, India" states the country
     * plainly; it was simply never parsed out, leaving 5,828 of 8,790
     * active listings with a null country and no workable India filter.
     */
    country: resolveCountry(clean(job.location), clean(job.country)),
    mode: classifyMode(job),

    salaryMin: hasSalary ? (salary!.min ?? null) : null,
    salaryMax: hasSalary ? (salary!.max ?? null) : null,
    salaryCurrency: hasSalary ? (clean(salary!.currency) ?? null) : null,
    salaryPeriod: hasSalary ? (clean(salary!.period) ?? null) : null,
    salaryRaw: clean(salary?.raw) ?? null,

    skills: (job.skills ?? []).map((s) => s.trim()).filter(Boolean),

    // Never inferred. Only a source-stated closing date lands here.
    deadline: job.deadline ?? null,
    postedAt: job.postedAt ?? null,

    experienceLevel: classifyExperience(job),
    // No public ATS states these. They stay empty rather than invented.
    gradBatches: [],
    degrees: [],
    branches: [],

    descriptionHtml: clean(job.descriptionHtml) ?? null,
    descriptionText: job.descriptionText?.trim() || null,

    applicationUrl: job.applicationUrl,
    externalId: job.externalId,
    externalUrl: job.externalUrl,

    contentHash: "",
  };

  normalized.contentHash = computeContentHash(normalized);
  return normalized;
}

export function isValidationFailure(
  value: NormalizedJob | ValidationFailure,
): value is ValidationFailure {
  return "reason" in value;
}

export interface NormalizeBatchResult {
  jobs: NormalizedJob[];
  rejected: { externalId: string; reason: string; field?: string }[];
}

export function normalizeBatch(
  jobs: RawJob[],
  options: NormalizeOptions = {},
): NormalizeBatchResult {
  const out: NormalizedJob[] = [];
  const rejected: NormalizeBatchResult["rejected"] = [];

  for (const job of jobs) {
    const result = normalize(job, options);
    if (isValidationFailure(result)) {
      rejected.push({
        externalId: job.externalId ?? "(none)",
        reason: result.reason,
        field: result.field,
      });
    } else {
      out.push(result);
    }
  }

  return { jobs: out, rejected };
}
