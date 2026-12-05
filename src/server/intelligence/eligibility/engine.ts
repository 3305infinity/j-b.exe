import { isKnown, type JobIntelligence } from "@/server/intelligence/types";

/**
 * Explainable eligibility.
 *
 * The distinction this engine exists to protect:
 *
 *   A requirement the candidate FAILS          -> ineligible (hard blocker)
 *   A requirement we cannot CHECK              -> insufficient information
 *
 * These are not the same, and collapsing them is the obvious bug. If a job
 * says "2027 batch only" and we do not know the candidate's graduation year,
 * that is **not** a pass. It is unknown, and it is reported as unknown — the
 * candidate is told exactly what to fill in to get a real answer.
 *
 * Equally, a requirement the employer never stated is not a blocker. Silence
 * from the employer is not a rule.
 */

export type EligibilityVerdict =
  | "ELIGIBLE"
  | "PROBABLY_ELIGIBLE"
  | "INELIGIBLE"
  | "INSUFFICIENT_INFO";

export interface CandidateProfile {
  gradYear?: number | null;
  cgpa?: number | null;
  backlogs?: number | null;
  degree?: string | null;
  branch?: string | null;
  experienceYears?: number | null;
  skills?: string[];
}

export type CheckOutcome = "pass" | "fail" | "unknown" | "not-applicable";

export interface EligibilityCheck {
  /** Field key, e.g. "gradBatches". */
  criterion: string;
  outcome: CheckOutcome;
  /** Plain-language explanation shown to the user. */
  reason: string;
  /** What the employer requires, when stated. */
  required?: string;
  /** What the candidate has, when known. */
  candidate?: string;
  /** The employer's own words backing the requirement. */
  evidence?: string | null;
  /** Only `true` when failing this makes the candidate ineligible. */
  isHardBlocker: boolean;
}

export interface EligibilityResult {
  verdict: EligibilityVerdict;
  /** One-line summary suitable for a badge. */
  summary: string;
  checks: EligibilityCheck[];
  /** Criteria the candidate fails outright. */
  blockers: EligibilityCheck[];
  /** Criteria that could not be evaluated, and why. */
  unknowns: EligibilityCheck[];
  /** Profile fields that would resolve the unknowns. */
  missingProfileFields: string[];
  /** Advisory only — never affects the verdict. */
  skillOverlap: {
    matched: string[];
    missingRequired: string[];
    missingPreferred: string[];
  };
}

function notApplicable(criterion: string, reason: string): EligibilityCheck {
  return { criterion, outcome: "not-applicable", reason, isHardBlocker: false };
}

/* -------------------------------------------------------------------------- */

function checkGradBatch(
  intel: JobIntelligence,
  profile: CandidateProfile,
): EligibilityCheck {
  const field = intel.eligibility.gradBatches;

  if (!isKnown(field)) {
    return notApplicable(
      "gradBatches",
      "The employer did not state a graduation batch requirement.",
    );
  }

  const required = field.value!;
  const requiredLabel = required.join(", ");

  if (profile.gradYear === null || profile.gradYear === undefined) {
    // The case this engine exists for: a stated requirement we cannot check
    // is unknown, never a pass.
    return {
      criterion: "gradBatches",
      outcome: "unknown",
      reason: `This role is limited to the ${requiredLabel} batch, but your graduation year is not set.`,
      required: requiredLabel,
      evidence: field.snippet,
      isHardBlocker: false,
    };
  }

  const matches = required.includes(profile.gradYear);

  return {
    criterion: "gradBatches",
    outcome: matches ? "pass" : "fail",
    reason: matches
      ? `Your ${profile.gradYear} graduation year is in the eligible batch.`
      : `This role is limited to the ${requiredLabel} batch; you graduate in ${profile.gradYear}.`,
    required: requiredLabel,
    candidate: String(profile.gradYear),
    evidence: field.snippet,
    isHardBlocker: !matches,
  };
}

function checkCgpa(
  intel: JobIntelligence,
  profile: CandidateProfile,
): EligibilityCheck {
  const field = intel.eligibility.minCgpa;

  if (!isKnown(field)) {
    return notApplicable("minCgpa", "The employer did not state a CGPA cut-off.");
  }

  const required = field.value!;

  if (profile.cgpa === null || profile.cgpa === undefined) {
    return {
      criterion: "minCgpa",
      outcome: "unknown",
      reason: `A minimum CGPA of ${required} is required, but your CGPA is not set.`,
      required: String(required),
      evidence: field.snippet,
      isHardBlocker: false,
    };
  }

  const meets = profile.cgpa >= required;

  return {
    criterion: "minCgpa",
    outcome: meets ? "pass" : "fail",
    reason: meets
      ? `Your CGPA of ${profile.cgpa} meets the minimum of ${required}.`
      : `A minimum CGPA of ${required} is required; yours is ${profile.cgpa}.`,
    required: String(required),
    candidate: String(profile.cgpa),
    evidence: field.snippet,
    isHardBlocker: !meets,
  };
}

function checkBacklogs(
  intel: JobIntelligence,
  profile: CandidateProfile,
): EligibilityCheck {
  const field = intel.eligibility.maxBacklogs;

  if (!isKnown(field)) {
    return notApplicable(
      "maxBacklogs",
      "The employer did not state a backlog requirement.",
    );
  }

  const allowed = field.value!;

  if (profile.backlogs === null || profile.backlogs === undefined) {
    return {
      criterion: "maxBacklogs",
      outcome: "unknown",
      reason:
        allowed === 0
          ? "This role requires no active backlogs, but your backlog count is not set."
          : `Up to ${allowed} backlogs are permitted, but your backlog count is not set.`,
      required: allowed === 0 ? "No backlogs" : `At most ${allowed}`,
      evidence: field.snippet,
      isHardBlocker: false,
    };
  }

  const meets = profile.backlogs <= allowed;

  return {
    criterion: "maxBacklogs",
    outcome: meets ? "pass" : "fail",
    reason: meets
      ? allowed === 0
        ? "You have no active backlogs, as required."
        : `Your ${profile.backlogs} backlog(s) are within the limit of ${allowed}.`
      : allowed === 0
        ? `This role requires no active backlogs; you have ${profile.backlogs}.`
        : `At most ${allowed} backlogs are permitted; you have ${profile.backlogs}.`,
    required: allowed === 0 ? "No backlogs" : `At most ${allowed}`,
    candidate: String(profile.backlogs),
    evidence: field.snippet,
    isHardBlocker: !meets,
  };
}

/** Degree and branch share a shape: a list where "Any" matches everything. */
function checkList(
  criterion: "degrees" | "branches",
  required: string[] | null,
  evidence: string | null,
  candidate: string | null | undefined,
  label: string,
): EligibilityCheck {
  if (!required || required.length === 0) {
    return notApplicable(
      criterion,
      `The employer did not state a ${label} requirement.`,
    );
  }

  if (required.includes("Any")) {
    return {
      criterion,
      outcome: "pass",
      reason: `Open to any ${label}.`,
      required: "Any",
      evidence,
      isHardBlocker: false,
    };
  }

  const requiredLabel = required.join(", ");

  if (!candidate) {
    return {
      criterion,
      outcome: "unknown",
      reason: `This role lists ${requiredLabel}, but your ${label} is not set.`,
      required: requiredLabel,
      evidence,
      isHardBlocker: false,
    };
  }

  const matches = required.some(
    (r) => r.toLowerCase() === candidate.toLowerCase(),
  );

  return {
    criterion,
    outcome: matches ? "pass" : "fail",
    reason: matches
      ? `Your ${label} (${candidate}) is listed.`
      : `This role lists ${requiredLabel}; yours is ${candidate}.`,
    required: requiredLabel,
    candidate,
    evidence,
    isHardBlocker: !matches,
  };
}

function checkExperience(
  intel: JobIntelligence,
  profile: CandidateProfile,
): EligibilityCheck {
  const field = intel.eligibility.minExperienceYears;

  if (!isKnown(field)) {
    return notApplicable(
      "minExperienceYears",
      "The employer did not state an experience requirement.",
    );
  }

  const required = field.value!;

  if (required === 0) {
    return {
      criterion: "minExperienceYears",
      outcome: "pass",
      reason: "No prior experience is required.",
      required: "None",
      evidence: field.snippet,
      isHardBlocker: false,
    };
  }

  if (profile.experienceYears === null || profile.experienceYears === undefined) {
    return {
      criterion: "minExperienceYears",
      outcome: "unknown",
      reason: `${required} year(s) of experience are required, but your experience is not set.`,
      required: `${required} year(s)`,
      evidence: field.snippet,
      isHardBlocker: false,
    };
  }

  const meets = profile.experienceYears >= required;

  return {
    criterion: "minExperienceYears",
    outcome: meets ? "pass" : "fail",
    reason: meets
      ? `Your ${profile.experienceYears} year(s) of experience meet the ${required}-year minimum.`
      : `${required} year(s) of experience are required; you have ${profile.experienceYears}.`,
    required: `${required} year(s)`,
    candidate: `${profile.experienceYears} year(s)`,
    evidence: field.snippet,
    // Experience is the one criterion employers routinely flex on, so it is
    // a soft signal rather than a hard blocker.
    isHardBlocker: false,
  };
}

/* -------------------------------------------------------------------------- */

const PROFILE_FIELD_FOR: Record<string, string> = {
  gradBatches: "gradYear",
  minCgpa: "cgpa",
  maxBacklogs: "backlogs",
  degrees: "degree",
  branches: "branch",
  minExperienceYears: "experienceYears",
};

export function evaluateEligibility(
  intel: JobIntelligence,
  profile: CandidateProfile,
): EligibilityResult {
  const checks: EligibilityCheck[] = [
    checkGradBatch(intel, profile),
    checkCgpa(intel, profile),
    checkBacklogs(intel, profile),
    checkList(
      "degrees",
      intel.eligibility.degrees.value,
      intel.eligibility.degrees.snippet,
      profile.degree,
      "degree",
    ),
    checkList(
      "branches",
      intel.eligibility.branches.value,
      intel.eligibility.branches.snippet,
      profile.branch,
      "branch",
    ),
    checkExperience(intel, profile),
  ];

  const blockers = checks.filter((c) => c.outcome === "fail" && c.isHardBlocker);
  const softFails = checks.filter(
    (c) => c.outcome === "fail" && !c.isHardBlocker,
  );
  const unknowns = checks.filter((c) => c.outcome === "unknown");
  const passes = checks.filter((c) => c.outcome === "pass");

  /* --- skills are advisory and never change the verdict ---------------- */
  const candidateSkills = new Set(
    (profile.skills ?? []).map((s) => s.toLowerCase()),
  );

  const matched: string[] = [];
  const missingRequired: string[] = [];
  for (const skill of intel.requiredSkills) {
    if (candidateSkills.has(skill.skillId) || candidateSkills.has(skill.name.toLowerCase())) {
      matched.push(skill.name);
    } else {
      missingRequired.push(skill.name);
    }
  }

  const missingPreferred = intel.preferredSkills
    .filter(
      (s) =>
        !candidateSkills.has(s.skillId) &&
        !candidateSkills.has(s.name.toLowerCase()),
    )
    .map((s) => s.name);

  /* --- verdict ---------------------------------------------------------- */
  let verdict: EligibilityVerdict;
  let summary: string;

  if (blockers.length > 0) {
    // A hard failure is decisive regardless of what else is unknown.
    verdict = "INELIGIBLE";
    summary =
      blockers.length === 1
        ? blockers[0].reason
        : `${blockers.length} requirements are not met.`;
  } else if (unknowns.length > 0) {
    verdict = "INSUFFICIENT_INFO";
    const fields = unknowns
      .map((u) => PROFILE_FIELD_FOR[u.criterion])
      .filter(Boolean);
    summary = `Cannot confirm eligibility: ${fields.join(", ")} missing from your profile.`;
  } else if (passes.length === 0) {
    // Employer stated nothing checkable. Not a confirmation of eligibility.
    verdict = "PROBABLY_ELIGIBLE";
    summary =
      "No eligibility criteria were stated, so there is nothing blocking you.";
  } else if (softFails.length > 0) {
    verdict = "PROBABLY_ELIGIBLE";
    summary = `${softFails[0].reason} This is often flexible.`;
  } else {
    verdict = "ELIGIBLE";
    summary = `You meet all ${passes.length} stated requirement(s).`;
  }

  return {
    verdict,
    summary,
    checks,
    blockers,
    unknowns,
    missingProfileFields: [
      ...new Set(
        unknowns.map((u) => PROFILE_FIELD_FOR[u.criterion]).filter(Boolean),
      ),
    ],
    skillOverlap: { matched, missingRequired, missingPreferred },
  };
}
