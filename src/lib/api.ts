/**
 * Client-side API types and fetcher.
 *
 * One rule runs through this file: **a failed request is reported, never
 * papered over.** Nothing here falls back to placeholder data, because a
 * fabricated job listing is worse than an error message.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function fetcher<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { accept: "application/json" } });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(
      body.error ?? `Request failed (${response.status})`,
      response.status,
      body.detail,
    );
  }

  return response.json() as Promise<T>;
}

/**
 * True when a request failed only because nobody is signed in.
 *
 * Worth distinguishing: "sign in to see your shortlist" and "your shortlist
 * failed to load" are different messages, and showing the second to a
 * logged-out visitor is both wrong and alarming.
 */
export function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export async function mutateJson<T>(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new ApiError(
      payload.error ?? `Request failed (${response.status})`,
      response.status,
      payload.detail,
    );
  }

  return response.json() as Promise<T>;
}

/* -------------------------------------------------------------------------- */
/*                                   Types                                    */
/* -------------------------------------------------------------------------- */

export type CompensationKind =
  | "paid"
  | "unpaid"
  | "undisclosed"
  | "performance-based";

export interface JobCompensation {
  kind: CompensationKind;
  raw: string | null;
  currency: string | null;
  period: string | null;
  min: number | null;
  max: number | null;
  monthlyInrMin: number | null;
  monthlyInrMax: number | null;
  isApproximate: boolean;
}

/** Only what the employer stated. Null means "not stated", never zero. */
export interface JobEligibility {
  gradBatches: number[] | null;
  minCgpa: number | null;
  maxBacklogs: number | null;
  degrees: string[] | null;
  branches: string[] | null;
  minExperienceYears: number | null;
}

/**
 * How a card should present where a role is.
 *
 * The employer's own wording is always shown and never rewritten — it is
 * often more useful than the country ("Bengaluru, in" tells you the city).
 * The resolved country is appended only when the wording does not already
 * carry it, so "Bangalore, India" does not become "Bangalore, India ·
 * India" while "Hybrid" and "Ho Chi Minh city, vn" both gain the country
 * that the filters actually ran on.
 *
 * Returns the country separately rather than a joined string so the caller
 * can style it as the derived value it is.
 */
export function describePlace(
  location: string | null,
  country: string | null,
): { text: string; country: string | null; countryKnown: boolean } {
  const text = location?.trim() || "Location not specified by employer";

  if (!country) return { text, country: null, countryKnown: false };

  const alreadyStated = location
    ? location.toLowerCase().includes(country.toLowerCase())
    : false;

  return {
    text,
    country: alreadyStated ? null : country,
    countryKnown: true,
  };
}

export interface JobCard {
  id: string;
  slug: string;
  title: string;
  company: string;
  companySlug: string;
  companyMark: string;
  type: string;
  roleCategory: string;
  location: string | null;
  /** The country we resolved, not the employer's wording. Null when unknown. */
  country: string | null;
  mode: string;
  compensation: JobCompensation;
  postedAt: string | null;
  deadline: string | null;
  lastVerifiedAt: string;
  requiredSkills: string[];
  preferredSkills: string[];
  eligibility: JobEligibility | null;
  experienceLevel: string;
  applicationUrl: string;
  sources: string[];
  intelligenceStatus: string;
  lifecycle: string;
  freshness: Freshness;
  /**
   * Whether the application URL still reaches this posting.
   *
   * Verified in the background, never on render. PENDING means exactly
   * that — not checked — and is reported as such rather than assumed good.
   */
  link: {
    status: "PENDING" | "OK" | "REDIRECTED" | "DEAD" | "UNREACHABLE" | "BLOCKED";
    checkedAt: string | null;
    note: string | null;
  };
}

/**
 * How current a listing is.
 *
 * Four distinct dates, because they mean four different things, plus a state
 * the UI can colour. `stillListedAtSource` is deliberately not a claim that
 * the application URL was tested — nothing fetches employer sites on render.
 */
export interface Freshness {
  state: "fresh" | "aging" | "stale" | "closed";
  label: string;
  detail: string;
  daysSinceVerified: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastVerifiedAt: string;
  contentUpdatedAt: string;
  stillListedAtSource: boolean;
}

export interface SectionsResponse {
  sections: {
    id: string;
    title: string;
    /** The rule that built this shelf. Always shown. */
    because: string;
    items: JobCard[];
    total: number;
    href: string;
    /** Per-job explanations. Present on the recommended shelf only. */
    reasons?: Record<string, string[]>;
  }[];
  /**
   * Categories Discover queries for and that hold nothing right now.
   *
   * Named rather than silently omitted, so an absent shelf reads as
   * "not covered yet" instead of leaving the reader to guess.
   */
  emptyCategories?: { id: string; title: string }[];
  /** Set when the user must fill something in before recommendations work. */
  recommendationPrompt: string | null;
  signedIn: boolean;
}

export interface JobsResponse {
  pagination: {
    limit: number;
    offset: number;
    total: number;
    hasMore: boolean;
    /**
     * The free-text search hit its ranking ceiling, so `total` counts the
     * best-ranked slice and not every match. The UI must say so.
     */
    searchTruncated?: boolean;
  };
  items: JobCard[];
  facets?: Facets;
}

export interface Facets {
  types: { value: string; count: number }[];
  modes: { value: string; count: number }[];
  experienceLevels: { value: string; count: number }[];
  companies: { slug: string; name: string; count: number }[];
  locations: string[];
  countries: { value: string; count: number }[];
  /** One entry per location scope except "all", counted via the real clause. */
  scopes?: { value: string; count: number }[];
  sources: { value: string; count: number }[];
}

/* --------------------------- Job detail payload --------------------------- */

/**
 * One extracted value with the evidence behind it.
 *
 * `assertion` is the field that matters most: "explicit" means the employer
 * wrote it, "inferred" means we worked it out. The UI must label them
 * differently, and an inferred value is never presented as a requirement.
 */
export interface Evidence<T> {
  value: T | null;
  snippet: string | null;
  offset?: number | null;
  confidence: number;
  method: "source-field" | "pattern" | "taxonomy" | "llm" | "inference";
  assertion: "explicit" | "inferred";
  note?: string;
}

export interface ExtractedSkill {
  skillId: string;
  name: string;
  category: string;
  requirement: "REQUIRED" | "PREFERRED" | "INFERRED";
  matchedTerm: string | null;
  snippet: string | null;
  confidence: number;
  method: Evidence<unknown>["method"];
}

export interface JobIntelligencePayload {
  opportunityId: string;
  extractionVersion: number;
  status: string;
  sourceDescription: string | null;

  requiredSkills: ExtractedSkill[];
  preferredSkills: ExtractedSkill[];
  inferredSkills: ExtractedSkill[];

  responsibilities: Evidence<string[]>;
  qualifications: Evidence<string[]>;
  requiredDocuments: Evidence<string[]>;

  eligibility: {
    gradBatches: Evidence<number[]>;
    minCgpa: Evidence<number>;
    maxBacklogs: Evidence<number>;
    degrees: Evidence<string[]>;
    branches: Evidence<string[]>;
    minExperienceYears: Evidence<number>;
    maxExperienceYears: Evidence<number>;
  };

  employmentType: Evidence<string>;
  workMode: Evidence<"REMOTE" | "HYBRID" | "ONSITE">;
  location: Evidence<string>;
  durationMonths: Evidence<number>;
  deadline: Evidence<string>;

  compensation: JobCompensation & {
    conversionRate: number | null;
    conversionRateDate: string | null;
  };
  compensationEvidence: Evidence<string>;

  applicationUrl: string;
  unknownFields: string[];
  overallConfidence: number;
  warnings: string[];
  extractedAt: string;
  pipeline: string[];
}

export interface SourceRef {
  sourceId: string;
  externalId: string;
  externalUrl: string;
  isPrimary: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  disappearedAt: string | null;
}

export interface JobDetail {
  id: string;
  slug: string;
  title: string;
  company: { id: string; name: string; slug: string; mark: string };
  type: string;
  roleCategory: string;
  location: string | null;
  city: string | null;
  country: string | null;
  mode: string;

  /** Exactly as the source stated it. */
  salary: {
    min: number | null;
    max: number | null;
    currency: string | null;
    period: string | null;
    raw: string | null;
  };

  skills: string[];
  deadline: string | null;
  postedAt: string | null;

  /** Preserved verbatim from the source. */
  description: { text: string | null; html: string | null };

  applicationUrl: string;
  lifecycle: string;
  lastSeenAt: string;
  lastVerifiedAt: string;
  sources: SourceRef[];

  freshness: Freshness;

  intelligenceStatus: string;
  /** Null until extraction has run — a normal state, not an error. */
  intelligence: JobIntelligencePayload | null;

  similar: JobCard[];
}

export interface SavedResponse {
  items: (JobCard & { savedAt: string })[];
  ids: string[];
  total: number;
}

export type TrackerStage =
  | "interested"
  | "applied"
  | "assessment"
  | "interview"
  | "offer"
  | "rejected";

export interface TrackedApplication {
  id: string;
  opportunityId: string;
  stage: TrackerStage;
  note: string;
  link: string | null;
  appliedAt: string | null;
  createdAt: string;
  updatedAt: string;
  job: {
    id: string;
    title: string;
    company: string;
    companyMark: string;
    type: string;
    location: string | null;
    deadline: string | null;
    applicationUrl: string;
    intelligenceStatus: string;
  };
}

export interface ApplicationsResponse {
  items: TrackedApplication[];
  total: number;
}

/**
 * The signed-in user's profile.
 *
 * Every optional field is nullable rather than defaulted. That is load-bearing:
 * the eligibility engine reads `gradYear`, `cgpa` and `backlogs`, and must be
 * able to tell "does not qualify" from "we cannot tell yet". A `cgpa` of 0
 * would silently fail every minimum; a `backlogs` of 0 would silently pass
 * every "no backlogs" rule.
 */
export interface UserProfile {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  headline: string | null;
  bio: string | null;
  location: string | null;
  college: string | null;
  gradYear: number | null;
  degree: string | null;
  branch: string | null;
  cgpa: number | null;
  backlogs: number | null;
  skills: string[];
  preferredTypes: string[];
  preferredModes: string[];
  preferredRoles: string[];
  preferredLocations: string[];
  minStipend: number;
  expectedStipend: number | null;
  /** Null until onboarding is finished or explicitly skipped. */
  onboardedAt: string | null;
  links: { label: string; url: string }[];
}

export interface ProfileResponse {
  profile: UserProfile | null;
  hasProfile: boolean;
  needsOnboarding: boolean;
}

/* ------------------------------ Eligibility ------------------------------ */

export type EligibilityVerdict =
  | "ELIGIBLE"
  | "PROBABLY_ELIGIBLE"
  | "INELIGIBLE"
  | "INSUFFICIENT_INFO";

export interface EligibilityCheck {
  criterion: string;
  outcome: "pass" | "fail" | "unknown" | "not-applicable";
  reason: string;
  required?: string;
  candidate?: string;
  /** The employer's own words backing the requirement. */
  evidence?: string | null;
  /** Only true when failing this is disqualifying. */
  isHardBlocker: boolean;
}

export interface EligibilityResponse {
  opportunityId: string;
  verdict: EligibilityVerdict;
  summary: string;
  checks: EligibilityCheck[];
  /** Criteria the user fails outright. */
  blockers: EligibilityCheck[];
  /** Criteria that could not be evaluated, kept separate from blockers. */
  unknowns: EligibilityCheck[];
  /** Profile fields that would turn an unknown into a real answer. */
  missingProfileFields: string[];
  /** Advisory only. Never affects the verdict. */
  skillOverlap: {
    matched: string[];
    missingRequired: string[];
    missingPreferred: string[];
  };
  /** False when the listing has not been analysed yet. */
  extracted: boolean;
}

export interface Alert {
  id: string;
  name: string;
  query: string;
  enabled: boolean;
  lastRunAt: string | null;
  createdAt: string;
}

export interface AlertsResponse {
  items: Alert[];
  total: number;
  /** False while nothing delivers alerts. The UI must not imply otherwise. */
  deliveryEnabled: boolean;
}

export interface StatsResponse {
  catalog: {
    total: number;
    byType: Record<string, number>;
    extracted: number;
    companies: number;
  };
  user: {
    saved: number;
    tracked: number;
    byStage: Record<string, number>;
    byType: Record<string, number>;
    submitted: number;
    advanced: number;
    /** Null when nothing has been submitted — not 0%. */
    responseRate: number | null;
    offers: number;
  } | null;
}

/* -------------------------------------------------------------------------- */
/*                                 Formatting                                 */
/* -------------------------------------------------------------------------- */

/**
 * Compensation for display.
 *
 * Undisclosed and unpaid are different states and must read differently —
 * telling a student a role pays nothing when the employer simply did not say
 * is the kind of error that costs them an application.
 */
export function describeCompensation(c: JobCompensation): {
  label: string;
  tone: "paid" | "unpaid" | "unknown";
  detail: string | null;
} {
  if (c.kind === "unpaid") {
    return {
      label: "Unpaid",
      tone: "unpaid",
      detail: "The employer states this role is unpaid.",
    };
  }
  if (c.kind === "performance-based") {
    return {
      label: "Performance-based",
      tone: "unknown",
      detail: c.raw,
    };
  }
  if (c.kind === "undisclosed" || (!c.raw && c.min === null)) {
    return {
      label: "Not specified by employer",
      tone: "unknown",
      detail: "The employer did not state compensation. This is not the same as unpaid.",
    };
  }

  return {
    label: c.raw ?? "Disclosed",
    tone: "paid",
    detail: c.isApproximate && c.monthlyInrMin
      ? `≈ ₹${c.monthlyInrMin.toLocaleString("en-IN")}/month equivalent (estimated)`
      : null,
  };
}

/** A short eligibility line, built only from stated requirements. */
export function describeEligibility(e: JobEligibility | null): string | null {
  if (!e) return null;

  const parts: string[] = [];
  if (e.gradBatches?.length) parts.push(`${e.gradBatches.join(", ")} batch`);
  if (e.minCgpa !== null) parts.push(`CGPA ${e.minCgpa}+`);
  if (e.maxBacklogs === 0) parts.push("no backlogs");
  else if (e.maxBacklogs !== null) parts.push(`≤${e.maxBacklogs} backlogs`);
  if (e.degrees?.length && !e.degrees.includes("Any")) {
    parts.push(e.degrees.slice(0, 2).join("/"));
  }
  if (e.branches?.length && !e.branches.includes("Any")) {
    parts.push(e.branches.slice(0, 3).join("/"));
  }

  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Who can apply, for a card.
 *
 * Deliberately separate from `describeEligibility`, which concatenates
 * everything the employer stated. This answers the two questions a student
 * asks first — *is my batch eligible* and *do I need experience* — and
 * answers them with "Not specified by employer" rather than silence when
 * the posting says nothing.
 *
 * The silence case matters most. An internship that names no batch is not
 * an internship open to every batch; it is an internship whose employer did
 * not say. Rendering nothing there invites the reader to assume the former.
 */
export function describeWhoCanApply(
  eligibility: JobEligibility | null,
  experienceLevel: string,
): {
  batch: string;
  batchKnown: boolean;
  experience: string;
  experienceKnown: boolean;
} {
  const batches = eligibility?.gradBatches;

  const batch = batches?.length
    ? `${batches.join(", ")} batch`
    : "Batch not specified by employer";

  // `minExperienceYears` is the employer's own number. The coarse
  // experienceLevel is a fallback, and UNKNOWN stays unknown.
  const years = eligibility?.minExperienceYears;

  const experience =
    years !== null && years !== undefined
      ? years === 0
        ? "No experience required"
        : `${years}+ year${years === 1 ? "" : "s"} experience`
      : experienceLevel === "NONE"
        ? "No experience required"
        : experienceLevel === "ENTRY"
          ? "Entry level"
          : experienceLevel === "MID"
            ? "Mid level"
            : "Experience not specified";

  return {
    batch,
    batchKnown: Boolean(batches?.length),
    experience,
    /*
     * Both flags exist so a caller can tell "the employer said nothing"
     * apart from "the employer said no experience is needed" without
     * matching on the English of the label above. A surface that has
     * room for the absence still prints it; one that does not can skip
     * the row rather than fill it with two apologies.
     */
    experienceKnown: experience !== "Experience not specified",
  };
}

/** "3 days left" from an ISO deadline, or null when none was stated. */
export function describeDeadline(
  iso: string | null,
): { label: string; urgent: boolean } | null {
  if (!iso) return null;

  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;

  const days = Math.ceil((ms - Date.now()) / 86_400_000);
  if (days < 0) return { label: "Closed", urgent: false };
  if (days === 0) return { label: "Closes today", urgent: true };
  if (days === 1) return { label: "1 day left", urgent: true };
  if (days <= 7) return { label: `${days} days left`, urgent: true };
  return { label: `${days} days left`, urgent: false };
}

export function describePosted(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;

  const days = Math.floor((Date.now() - ms) / 86_400_000);
  if (days <= 0) return "Posted today";
  if (days === 1) return "Posted yesterday";
  if (days < 7) return `Posted ${days} days ago`;
  const weeks = Math.round(days / 7);
  return weeks === 1 ? "Posted 1 week ago" : `Posted ${weeks} weeks ago`;
}
