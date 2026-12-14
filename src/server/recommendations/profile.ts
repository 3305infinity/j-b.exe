import "server-only";

import type { PrismaClient } from "@prisma/client";

import { getPrisma } from "@/server/db";
import type { RecommendationProfile } from "@/server/recommendations/engine";

/**
 * Loads the matching profile for one user.
 *
 * Exists so that the matching profile is assembled in exactly one place.
 * Before this, `/api/opportunities/sections` built it inline; a second
 * caller would have had to re-list the columns, and the first field one of
 * them forgot would have silently changed people's results — a profile
 * missing `cgpa` turns a confirmed eligibility into an unknown one without
 * anything looking broken.
 *
 * ## No new fields
 *
 * Every value here already existed on `User`. Personalisation reads the
 * profile the user filled in during onboarding; it does not ask for the
 * same facts twice under different names.
 *
 * `experienceYears` is the one thing the engine wants and the profile does
 * not hold. It is passed as null rather than derived from `gradYear`:
 * graduating in 2024 does not mean two years of relevant experience, and an
 * invented number here would turn "we cannot check this" into a confident
 * wrong answer about whether someone qualifies.
 */
export const PROFILE_SELECT = {
  gradYear: true,
  cgpa: true,
  backlogs: true,
  degree: true,
  branch: true,
  skills: true,
  preferredTypes: true,
  preferredModes: true,
  preferredRoles: true,
  preferredLocations: true,
  expectedStipend: true,
  minStipend: true,
} as const;

type ProfileRow = {
  gradYear: number | null;
  cgpa: number | null;
  backlogs: number | null;
  degree: string | null;
  branch: string | null;
  skills: string[];
  preferredTypes: string[];
  preferredModes: string[];
  preferredRoles: string[];
  preferredLocations: string[];
  expectedStipend: number | null;
  minStipend: number;
};

export function toRecommendationProfile(
  row: ProfileRow,
): RecommendationProfile {
  return {
    gradYear: row.gradYear,
    cgpa: row.cgpa,
    backlogs: row.backlogs,
    degree: row.degree,
    branch: row.branch,
    experienceYears: null,
    skills: row.skills,
    preferredTypes: row.preferredTypes,
    preferredModes: row.preferredModes,
    preferredRoles: row.preferredRoles,
    preferredLocations: row.preferredLocations,
    // `expectedStipend` is what they hope for; `minStipend` is the floor
    // they set. The floor is the honest expectation to match against when
    // no hope was stated.
    expectedStipend: row.expectedStipend ?? (row.minStipend || null),
  };
}

export async function loadProfile(
  userId: string,
  db: PrismaClient = getPrisma(),
): Promise<RecommendationProfile | null> {
  const row = await db.user.findUnique({
    where: { id: userId },
    select: PROFILE_SELECT,
  });

  return row ? toRecommendationProfile(row as ProfileRow) : null;
}
