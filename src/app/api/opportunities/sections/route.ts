import { NextResponse } from "next/server";

import { toCard } from "@/server/catalog/card";
import { searchExplore } from "@/server/catalog/explore";
import type { CatalogJob } from "@/server/catalog/types";
import { getPrisma } from "@/server/db";
import { recommend } from "@/server/recommendations/engine";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * The shelves on Explore.
 *
 * Two rules govern what comes back:
 *
 *  1. **A section only exists when it has real jobs in it.** An empty
 *     "Internships for the 2027 batch" shelf implies the catalog has none,
 *     when usually it means nobody stated a batch. Empty shelves are
 *     dropped, not rendered as a sad face.
 *
 *  2. **Personalised sections need a profile and say so.** With nothing to
 *     match on, "Recommended for you" is returned as a prompt rather than as
 *     an arbitrary slice of the catalog dressed up as a recommendation.
 *
 * Each section carries a `because` line explaining the rule that built it,
 * which the UI shows. A shelf whose selection criteria you cannot see is
 * indistinguishable from an ad.
 */

const SHELF_SIZE = 8;
/** How many candidates the ranker considers. Bounded; it ranks in memory. */
const CANDIDATE_POOL = 200;

interface Section {
  id: string;
  title: string;
  /** The rule that produced this shelf, in plain words. */
  because: string;
  items: ReturnType<typeof toCard>[];
  total: number;
  /** Deep link into Explore with the same filters applied. */
  href: string;
  /** Per-item explanations, keyed by job id. Recommendations only. */
  reasons?: Record<string, string[]>;
}

/**
 * Resolves shelf builders one at a time.
 *
 * `Promise.all` over eleven shelves opened eleven concurrent query sets
 * against a pooler that allows fifteen connections for the entire project,
 * and the endpoint failed outright. Shelves are not latency-critical and
 * the work is identical either way, so they are resolved in sequence.
 */
async function inSequence<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = [];
  for (const task of tasks) out.push(await task());
  return out;
}

/** Runs one Explore query and shapes it into a shelf. */
async function shelf(
  id: string,
  title: string,
  because: string,
  query: string,
): Promise<Section | null> {
  const params = new URLSearchParams(query);
  const { parseExploreFilters } = await import("@/server/catalog/query");

  const page = await searchExplore({
    ...parseExploreFilters(params),
    limit: SHELF_SIZE,
  });

  if (page.items.length === 0) return null;

  return {
    id,
    title,
    because,
    items: page.items.map(toCard),
    total: page.total,
    href: `/explore?${query}`,
  };
}

export async function GET() {
  const user = await getSessionUser();
  const sections: Section[] = [];

  /* --- Recommended for you ---------------------------------------------- */

  let recommendationPrompt: string | null = null;

  if (user) {
    const profile = await getPrisma().user.findUnique({
      where: { id: user.id },
      select: {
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
      },
    });

    if (profile) {
      const pool = await searchExplore({ limit: CANDIDATE_POOL });

      const result = recommend(pool.items as CatalogJob[], {
        gradYear: profile.gradYear,
        cgpa: profile.cgpa,
        backlogs: profile.backlogs,
        degree: profile.degree,
        branch: profile.branch,
        experienceYears: null,
        skills: profile.skills,
        preferredTypes: profile.preferredTypes,
        preferredModes: profile.preferredModes,
        preferredRoles: profile.preferredRoles,
        preferredLocations: profile.preferredLocations,
        expectedStipend: profile.expectedStipend,
      });

      if (result.profileIsEmpty) {
        recommendationPrompt =
          "Tell us your batch, branch and skills and we can line jobs up against them.";
      } else if (result.items.length > 0) {
        const top = result.items.slice(0, SHELF_SIZE);

        sections.push({
          id: "recommended",
          title: "Recommended for you",
          because:
            "Matched against what you told us — nothing here is a guess, and every card says what lined up.",
          items: top.map((r) => toCard(r.job)),
          total: result.items.length,
          href: "/explore",
          reasons: Object.fromEntries(
            top.map((r) => [r.job.id, r.reasons.map((reason) => reason.label)]),
          ),
        });
      } else {
        recommendationPrompt =
          "Nothing in the catalog lines up with your profile yet. More listings arrive with every ingestion run.";
      }
    }
  }

  /* --- The rest, built from the same filters Explore uses --------------- */

  const built = await inSequence([
    () => shelf(
      "recent",
      "Recently added",
      "Posted within the last week, newest first.",
      "posted=7&sort=recent",
    ),
    () => shelf(
      "closing",
      "Closing soon",
      "Has a deadline the employer actually stated, within two weeks.",
      "closing=14&sort=deadline",
    ),
    () => shelf(
      "remote",
      "Remote opportunities",
      "The employer stated this role is remote.",
      "mode=REMOTE&sort=recent",
    ),
    () => shelf(
      "no-experience",
      "No experience required",
      "The posting explicitly says no prior experience is needed.",
      "noexp=1&sort=recent",
    ),
    () => shelf(
      "updated",
      "Recently updated",
      "Confirmed at the source in the last three days.",
      "sort=recent",
    ),

    /*
     * One shelf per presentation category, so Discover is genuinely the
     * single destination rather than a jobs page with other things buried
     * behind a filter. Each expands to the same comma-separated type list
     * the filter layer already uses, so "See all" lands on a real,
     * shareable Explore URL.
     *
     * Empty ones are dropped by `shelf`, which matters here: a
     * "Scholarships & Fellowships" heading above nothing would imply the
     * catalog covers them when no connector currently supplies any.
     */
    () => shelf(
      "fresher",
      "Fresher and entry-level",
      "The posting states that no prior experience is required.",
      "noexp=1&sort=recent",
    ),
    () => shelf(
      "hackathons",
      "Hackathons & buildathons",
      "Hackathons, buildathons and coding competitions currently listed.",
      "type=HACKATHON,BUILDATHON,COMPETITION&sort=recent",
    ),
    () => shelf(
      "funding",
      "Scholarships & fellowships",
      "Tuition grants and funded cohorts currently listed.",
      "type=SCHOLARSHIP,FELLOWSHIP&sort=recent",
    ),
    () => shelf(
      "research",
      "Research opportunities",
      "Lab assistantships and research programmes currently listed.",
      "type=RESEARCH&sort=recent",
    ),
    () => shelf(
      "programs",
      "Other programmes",
      "Bootcamps, training and career development programmes.",
      "type=PROGRAM&sort=recent",
    ),
  ]);

  /* --- Internships for the user's own batch ----------------------------- */

  if (user) {
    const profile = await getPrisma().user.findUnique({
      where: { id: user.id },
      select: { gradYear: true },
    });

    // Only when the user told us their year. Without it this shelf would be
    // "internships", which is already a filter chip.
    if (profile?.gradYear) {
      const batchShelf = await shelf(
        "batch",
        `Internships for the ${profile.gradYear} batch`,
        `These postings name ${profile.gradYear} as an eligible batch. Listings that stated no batch are not here — silence is not an invitation.`,
        `type=INTERNSHIP&batch=${profile.gradYear}&sort=recent`,
      );
      if (batchShelf) built.push(batchShelf);
    }
  }

  for (const section of built) {
    if (section) sections.push(section);
  }

  return NextResponse.json({
    sections,
    /** Null unless the user needs to fill something in to get recommendations. */
    recommendationPrompt,
    signedIn: Boolean(user),
  });
}
