import type { UserProfile } from "@/lib/api";

/**
 * How complete a profile is, and what each gap actually costs.
 *
 * The point is not a score. It is that every missing field has a concrete
 * consequence — a specific kind of requirement we cannot check — and saying
 * which one is more useful than a percentage on its own.
 *
 * Nothing here gates anything. A profile at 0% browses, searches, saves and
 * tracks exactly like a profile at 100%; the only difference is how many
 * eligibility answers come back as "can't tell yet".
 */

export interface CompletionField {
  key: keyof UserProfile;
  label: string;
  /** What filling this in actually enables. Shown verbatim to the user. */
  unlocks: string;
  filled: boolean;
  /**
   * True when the eligibility engine reads this field. Those are listed
   * first, because they are the ones that change an answer.
   */
  affectsEligibility: boolean;
}

export interface ProfileCompletion {
  fields: CompletionField[];
  filled: number;
  total: number;
  percent: number;
  /** Unfilled fields the eligibility engine reads, most useful first. */
  missingForEligibility: CompletionField[];
  /** Everything else still unfilled. */
  missingOptional: CompletionField[];
  isComplete: boolean;
}

function hasText(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function hasNumber(value: number | null | undefined): boolean {
  // Zero is a real answer for backlogs, so this checks for null, not falsiness.
  return typeof value === "number" && Number.isFinite(value);
}

export function profileCompletion(profile: UserProfile): ProfileCompletion {
  const fields: CompletionField[] = [
    {
      key: "name",
      label: "Your name",
      unlocks: "How we address you around the app.",
      filled: hasText(profile.name),
      affectsEligibility: false,
    },
    {
      key: "gradYear",
      label: "Graduation year",
      unlocks: "Checks against listings restricted to a specific batch.",
      filled: hasNumber(profile.gradYear),
      affectsEligibility: true,
    },
    {
      key: "degree",
      label: "Degree",
      unlocks: "Checks against listings that name a degree.",
      filled: hasText(profile.degree),
      affectsEligibility: true,
    },
    {
      key: "branch",
      label: "Branch",
      unlocks: "Checks against listings that name a branch.",
      filled: hasText(profile.branch),
      affectsEligibility: true,
    },
    {
      key: "cgpa",
      label: "CGPA",
      unlocks: "Checks against stated CGPA minimums.",
      filled: hasNumber(profile.cgpa),
      affectsEligibility: true,
    },
    {
      key: "backlogs",
      label: "Backlogs",
      unlocks: "Checks against listings that limit active backlogs.",
      filled: hasNumber(profile.backlogs),
      affectsEligibility: true,
    },
    {
      key: "skills",
      label: "Skills",
      unlocks: "Shows which of an employer's stated skills you already have.",
      filled: profile.skills.length > 0,
      affectsEligibility: true,
    },
    {
      key: "college",
      label: "College",
      unlocks: "Context on your profile. Not used for eligibility.",
      filled: hasText(profile.college),
      affectsEligibility: false,
    },
    {
      key: "preferredTypes",
      label: "What you're looking for",
      unlocks: "Shapes what we surface first. Never hides anything.",
      filled: profile.preferredTypes.length > 0,
      affectsEligibility: false,
    },
  ];

  const filled = fields.filter((f) => f.filled).length;
  const unfilled = fields.filter((f) => !f.filled);

  return {
    fields,
    filled,
    total: fields.length,
    percent: Math.round((filled / fields.length) * 100),
    missingForEligibility: unfilled.filter((f) => f.affectsEligibility),
    missingOptional: unfilled.filter((f) => !f.affectsEligibility),
    isComplete: filled === fields.length,
  };
}
