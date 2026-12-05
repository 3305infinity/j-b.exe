import {
  evaluateEligibility,
  type EligibilityResult,
  type CandidateProfile,
} from "@/server/intelligence/eligibility/engine";
import type { CatalogJob } from "@/server/catalog/types";

/**
 * Why a job is being recommended.
 *
 * ## The one rule
 *
 * **Eligibility and relevance are different questions and never mix.**
 *
 *   Eligibility asks: does the employer's stated rule exclude this person?
 *   Relevance asks:   is this the kind of job they said they want?
 *
 * A job the user is disqualified from is removed, not down-ranked — burying
 * it on page three while still implying it is open to them is worse than
 * leaving it out and saying how many were left out and why. A job whose
 * eligibility is *unknown* is kept, because silence from an employer is not
 * a rejection, and the card says the answer is unknown rather than implying
 * a pass.
 *
 * ## No scores
 *
 * There is no match percentage, and there will not be one. A number implies
 * a calibrated model of someone's chances, which nothing here has: we know
 * what the employer wrote down and what the user typed into a form. What we
 * can honestly do is order by how many concrete, stated things line up, and
 * then show those things. The score below exists only to sort; it is never
 * returned to the client, never rendered, and deliberately has no units.
 *
 * Every reason is a fact with a source — a skill the employer listed, a
 * location the user chose. Nothing is inferred into a reason.
 */

export interface RecommendationProfile extends CandidateProfile {
  preferredTypes?: string[];
  preferredModes?: string[];
  preferredRoles?: string[];
  preferredLocations?: string[];
  expectedStipend?: number | null;
}

/**
 * Reasons that come from the job alone rather than from the profile.
 *
 * They are worth showing — "and it needs no experience" is useful — but they
 * are true for everyone, so they can never be the *only* reason a job is
 * recommended. Otherwise every entry-level posting is "recommended for you"
 * regardless of who you are, and the shelf stops meaning anything.
 */
const JOB_INTRINSIC_REASONS = new Set(["no-experience"]);

/** One concrete thing that lines up, in the user's own terms. */
export interface RecommendationReason {
  kind:
    | "required-skill"
    | "preferred-skill"
    | "location"
    | "mode"
    | "type"
    | "role"
    | "batch"
    | "compensation"
    | "no-experience";
  /** Shown verbatim. Always a statement of fact, never a prediction. */
  label: string;
}

export interface Recommendation {
  job: CatalogJob;
  reasons: RecommendationReason[];
  eligibility: EligibilityResult | null;
  /** Internal ordering only. Never serialised to the client. */
  score: number;
}

export interface RecommendationSet {
  items: Recommendation[];
  /** Jobs removed because the user fails a stated requirement. */
  excluded: { job: CatalogJob; because: string }[];
  /**
   * True when the profile carries nothing to match on. Callers show a
   * prompt to fill it in rather than an empty list that looks like a bug.
   */
  profileIsEmpty: boolean;
}

/**
 * Weights.
 *
 * Ordered by how much each one actually tells us. A skill the employer
 * explicitly required is the strongest real signal available; a preferred
 * work mode is the weakest. These are not tuned against anything, because
 * there is nothing to tune against — no click data, no outcomes. They
 * encode a stated opinion about which facts matter most, and the reasons
 * list means a user can disagree with the order and still see why.
 */
const WEIGHT = {
  requiredSkill: 10,
  preferredSkill: 4,
  batch: 6,
  location: 5,
  role: 4,
  type: 3,
  compensation: 3,
  mode: 2,
  noExperience: 2,
} as const;

function normalise(value: string): string {
  return value.trim().toLowerCase();
}

/** Case-insensitive, whitespace-tolerant overlap between two lists. */
function overlap(left: string[], right: string[]): string[] {
  if (left.length === 0 || right.length === 0) return [];
  const have = new Set(right.map(normalise));
  return left.filter((item) => have.has(normalise(item)));
}

/**
 * Does the job's location satisfy any location the user named?
 *
 * Substring in both directions: "Bengaluru" should match "Bengaluru, India",
 * and a user who wrote "Bengaluru, KA" should match a job in "Bengaluru".
 */
function locationMatches(
  jobLocation: string | null,
  preferred: string[],
): string | null {
  if (!jobLocation || preferred.length === 0) return null;
  const job = normalise(jobLocation);

  for (const choice of preferred) {
    const want = normalise(choice);
    if (!want) continue;
    if (job.includes(want) || want.includes(job)) return choice;
  }
  return null;
}

/* -------------------------------------------------------------------------- */

function buildReasons(
  job: CatalogJob,
  profile: RecommendationProfile,
): { reasons: RecommendationReason[]; score: number } {
  const reasons: RecommendationReason[] = [];
  let score = 0;

  const intel = job.intelligence;
  const userSkills = profile.skills ?? [];

  /* --- skills the employer actually asked for --------------------------- */
  if (intel && userSkills.length > 0) {
    const required = overlap(
      intel.requiredSkills.map((s) => s.name),
      userSkills,
    );
    if (required.length > 0) {
      score += WEIGHT.requiredSkill * required.length;
      reasons.push({
        kind: "required-skill",
        label: `You have ${required.join(", ")}, which this role requires`,
      });
    }

    const preferred = overlap(
      intel.preferredSkills.map((s) => s.name),
      userSkills,
    );
    if (preferred.length > 0) {
      score += WEIGHT.preferredSkill * preferred.length;
      reasons.push({
        kind: "preferred-skill",
        label: `You have ${preferred.join(", ")}, listed as nice to have`,
      });
    }
  }

  /* --- graduation batch, stated explicitly ------------------------------ */
  // Only a positive signal when the employer named the batch AND it is the
  // user's. An unstated batch is not a match; it is an absence.
  const batches = intel?.eligibility.gradBatches.value ?? null;
  if (profile.gradYear && batches?.includes(profile.gradYear)) {
    score += WEIGHT.batch;
    reasons.push({
      kind: "batch",
      label: `Open to the ${profile.gradYear} batch`,
    });
  }

  /* --- location --------------------------------------------------------- */
  const matchedLocation = locationMatches(
    job.location,
    profile.preferredLocations ?? [],
  );
  if (matchedLocation) {
    score += WEIGHT.location;
    reasons.push({
      kind: "location",
      label: `In ${matchedLocation}, one of your preferred locations`,
    });
  } else if (
    job.mode === "REMOTE" &&
    (profile.preferredLocations ?? []).some((l) => normalise(l) === "remote")
  ) {
    score += WEIGHT.location;
    reasons.push({ kind: "location", label: "Remote, which you asked for" });
  }

  /* --- work mode -------------------------------------------------------- */
  if (
    job.mode !== "UNKNOWN" &&
    (profile.preferredModes ?? []).includes(job.mode)
  ) {
    score += WEIGHT.mode;
    reasons.push({
      kind: "mode",
      label: `${job.mode.charAt(0)}${job.mode.slice(1).toLowerCase()} work, which you prefer`,
    });
  }

  /* --- opportunity type and role --------------------------------------- */
  if ((profile.preferredTypes ?? []).includes(job.type)) {
    score += WEIGHT.type;
    reasons.push({
      kind: "type",
      label: `A ${job.type.replace(/_/g, "-").toLowerCase()} role, which you're looking for`,
    });
  }

  if ((profile.preferredRoles ?? []).includes(job.roleCategory)) {
    score += WEIGHT.role;
    reasons.push({
      kind: "role",
      label: `${job.roleCategory.charAt(0)}${job.roleCategory.slice(1).toLowerCase()} work, which you're after`,
    });
  }

  /* --- compensation ----------------------------------------------------- */
  // Only when the employer disclosed a figure. An undisclosed salary can
  // never satisfy an expectation, and saying it does would be a lie about
  // the single thing people most want to know.
  const monthly = intel?.compensation.monthlyInrMax ?? null;
  if (
    profile.expectedStipend &&
    profile.expectedStipend > 0 &&
    intel?.compensation.kind === "paid" &&
    monthly !== null &&
    monthly >= profile.expectedStipend
  ) {
    score += WEIGHT.compensation;
    reasons.push({
      kind: "compensation",
      label: "Pays at or above what you're expecting",
    });
  }

  /* --- open to first-timers --------------------------------------------- */
  if (job.experienceLevel === "NONE") {
    score += WEIGHT.noExperience;
    reasons.push({
      kind: "no-experience",
      label: "States that no experience is required",
    });
  }

  return { reasons, score };
}

/* -------------------------------------------------------------------------- */

/** True when a profile has nothing we could possibly match on. */
export function profileIsEmpty(profile: RecommendationProfile): boolean {
  return (
    !profile.gradYear &&
    !profile.degree &&
    !profile.branch &&
    (profile.skills?.length ?? 0) === 0 &&
    (profile.preferredTypes?.length ?? 0) === 0 &&
    (profile.preferredRoles?.length ?? 0) === 0 &&
    (profile.preferredModes?.length ?? 0) === 0 &&
    (profile.preferredLocations?.length ?? 0) === 0 &&
    !profile.expectedStipend
  );
}

/**
 * Ranks candidate jobs for one person.
 *
 * Candidates come in already filtered by the catalog — this does not query.
 * It is a pure function over jobs and a profile, which is what makes it
 * cheap to reason about and trivial to exercise.
 */
export function recommend(
  jobs: CatalogJob[],
  profile: RecommendationProfile,
  options: { limit?: number } = {},
): RecommendationSet {
  const empty = profileIsEmpty(profile);

  const items: Recommendation[] = [];
  const excluded: { job: CatalogJob; because: string }[] = [];

  for (const job of jobs) {
    const intel = job.intelligence;

    // Hard disqualifiers are settled before relevance is even considered.
    const eligibility = intel ? evaluateEligibility(intel, profile) : null;

    if (eligibility?.verdict === "INELIGIBLE") {
      const blocker = eligibility.blockers[0];
      excluded.push({
        job,
        because: blocker?.reason ?? eligibility.summary,
      });
      continue;
    }

    const { reasons, score } = buildReasons(job, profile);

    // At least one reason has to come from this person's profile. Nothing
    // concrete lining up would make "recommended" indistinguishable from
    // "any job at all".
    const matchesProfile = reasons.some(
      (reason) => !JOB_INTRINSIC_REASONS.has(reason.kind),
    );
    if (!matchesProfile) continue;

    items.push({ job, reasons, eligibility, score });
  }

  items.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;

    // Tie-break on a confirmed verdict over an unknown one, then on
    // freshness. Neither invents information.
    const rank = (r: Recommendation) =>
      r.eligibility?.verdict === "ELIGIBLE"
        ? 2
        : r.eligibility?.verdict === "PROBABLY_ELIGIBLE"
          ? 1
          : 0;

    const byVerdict = rank(b) - rank(a);
    if (byVerdict !== 0) return byVerdict;

    return Date.parse(b.job.lastSeenAt) - Date.parse(a.job.lastSeenAt);
  });

  return {
    items: options.limit ? items.slice(0, options.limit) : items,
    excluded,
    profileIsEmpty: empty,
  };
}
