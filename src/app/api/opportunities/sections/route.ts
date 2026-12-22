import { toCard } from "@/server/catalog/card";
import { searchExplore } from "@/server/catalog/explore";
import type { CatalogJob } from "@/server/catalog/types";
import { getPrisma } from "@/server/db";
import { privateJson } from "@/server/http/cache";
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
 * How many shelves may be in flight at once.
 *
 * `Promise.all` over every shelf once opened eleven concurrent query sets
 * against a pooler that allows fifteen connections for the whole project,
 * and the endpoint failed outright. The fix at the time was to run them
 * strictly one at a time, which overcorrected: the shelves then cost one
 * full round trip each, in series, for no reason — measured against the
 * development database, Postgres executes a shelf's heaviest query in 13ms
 * while the endpoint took 41 seconds. Nearly all of that was waiting.
 *
 * The real bound is the Prisma connection pool, which is already capped by
 * DATABASE_POOL_MAX (5 by default). Queries beyond it queue rather than
 * failing, so the server-side session cap cannot be breached from one
 * process however many shelves are started. This keeps a little headroom
 * under that cap for whatever else the request is doing.
 */
const SHELF_CONCURRENCY = 4;

/** Resolves shelf builders a few at a time, preserving their order. */
async function inSequence<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;

  async function worker() {
    for (;;) {
      const index = next++;
      if (index >= tasks.length) return;
      out[index] = await tasks[index]();
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(SHELF_CONCURRENCY, tasks.length) }, worker),
  );

  return out;
}

/**
 * Runs one Explore query and shapes it into a shelf.
 *
 * An empty result is returned rather than discarded, so the caller can say
 * which categories currently hold nothing. Dropping them silently is what
 * the UI does with the shelf itself — a "Scholarships" heading above an
 * empty rail implies a failed query rather than an uncovered category — but
 * dropping them *and* saying nothing leaves the reader unable to tell
 * "we cover this and found none today" from "we do not cover this at all".
 */
async function shelf(
  id: string,
  title: string,
  because: string,
  query: string,
): Promise<Section> {
  const params = new URLSearchParams(query);
  const { parseExploreFilters } = await import("@/server/catalog/query");

  const page = await searchExplore({
    ...parseExploreFilters(params),
    limit: SHELF_SIZE,
  });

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

  /*
   * India first, then everything else.
   *
   * This is an India-first product, and the shelf order is the strongest
   * statement it makes about that. Before this, the first shelf was
   * "Recently added" across the whole catalog — which, with one 626-job
   * international board syncing most often, opened the page on roles in
   * China and Vietnam. The India shelves now lead, and the worldwide
   * shelves follow them rather than replacing them: a genuine opportunity
   * abroad is still an opportunity, and deleting it would be a different
   * kind of lie than burying it.
   *
   * Every `because` line states the filter that actually ran. "Confirmed at
   * the source in the last three days" used to sit above a shelf whose
   * query was a bare `sort=recent` — a claim the data never backed, which
   * is the same as making a number up.
   */
  const built = await inSequence([
    () => shelf(
      "india-recent",
      "In India, newest first",
      "The country on the listing resolved to India. Ordered by the employer's own posting date.",
      "scope=india&sort=recent",
    ),
    () => shelf(
      "india-internships",
      "Internships in India",
      "Listings typed as internships whose country resolved to India.",
      "scope=india&type=INTERNSHIP&sort=recent",
    ),
    /*
     * Remote roles that name India themselves — never remote roles in
     * general. Plenty of remote postings are remote within one country or
     * one right-to-work area, and showing those here would tell an Indian
     * applicant they can apply when they cannot.
     */
    () => shelf(
      "remote-india",
      "Remote — open to applicants in India",
      "Remote listings that name India in the country or the employer's own location text. A posting that says only “Remote” is not counted: remote is not evidence of eligibility.",
      "scope=remote-india&sort=recent",
    ),
    () => shelf(
      "closing",
      "Closing soon",
      "Has a deadline the employer actually stated, falling within two weeks. Most listings carry no stated deadline and are not here.",
      "closing=14&sort=deadline",
    ),

    /*
     * One shelf per presentation category, so Discover is genuinely the
     * single destination rather than a jobs page with other things buried
     * behind a filter. Each expands to the same comma-separated type list
     * the filter layer already uses, so "See all" lands on a real,
     * shareable Explore URL.
     *
     * Empty ones are dropped by `shelf`, which matters here: a
     * "Scholarships" heading above nothing would imply the catalog covers
     * them when no connector currently supplies any. Coding challenges are
     * split out from hackathons for the same reason — kept together, a
     * category with no listings would hide inside one that has them, and
     * the shelf would appear to prove coverage it does not have.
     */
    () => shelf(
      "hackathons",
      "Hackathons & buildathons",
      "Listings typed as a hackathon or buildathon.",
      "type=HACKATHON,BUILDATHON&sort=recent",
    ),
    () => shelf(
      "challenges",
      "Coding challenges",
      "Listings typed as a competition or contest.",
      "type=COMPETITION&sort=recent",
    ),
    () => shelf(
      "research",
      "Research & fellowships",
      "Lab assistantships, research programmes and funded fellowships.",
      "type=RESEARCH,FELLOWSHIP&sort=recent",
    ),
    /*
     * Not India-scoped: only eleven listings in the whole catalog state
     * that no experience is required, so narrowing this to India would
     * empty it. It sits below the India shelves instead of being deleted —
     * the shelf is small and honest about what it is.
     */
    () => shelf(
      "no-experience",
      "No experience required",
      "The posting explicitly states that no prior experience is needed. Postings that said nothing about experience are not here — silence is not a “no experience needed”.",
      "noexp=1&sort=recent",
    ),
    () => shelf(
      "scholarships",
      "Scholarships",
      "Tuition grants and funded study.",
      "type=SCHOLARSHIP&sort=recent",
    ),
    () => shelf(
      "programs",
      "Programmes & bootcamps",
      "Bootcamps, training and career development programmes.",
      "type=PROGRAM&sort=recent",
    ),
    /*
     * The worldwide shelf, last. Opportunities outside India are kept and
     * labelled rather than removed — but they no longer open the page.
     */
    () => shelf(
      "global-recent",
      "Around the world",
      "Listings whose country resolved to somewhere other than India, newest first. Shown after the India shelves, not instead of them.",
      "scope=global&sort=recent",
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
      built.push(
        await shelf(
          "batch",
          `Internships for the ${profile.gradYear} batch`,
          `These postings name ${profile.gradYear} as an eligible batch. Listings that stated no batch are not here — silence is not an invitation.`,
          `type=INTERNSHIP&batch=${profile.gradYear}&sort=recent`,
        ),
      );
    }
  }

  /*
   * Split, rather than filtered.
   *
   * A category with nothing in it is a real fact about this catalog's
   * coverage, and the honest thing is to name it: the reader learns that
   * scholarships are not covered yet instead of inferring from an absent
   * heading that we simply chose not to show them. The counts come from
   * the same queries that built the shelves, so nothing here is asserted
   * that was not just measured.
   */
  const empty: { id: string; title: string }[] = [];

  for (const section of built) {
    if (section.items.length > 0) sections.push(section);
    else empty.push({ id: section.id, title: section.title });
  }

  /*
   * Private, and not a close call: the body carries `signedIn`, a
   * personalised recommendation set and a prompt addressed to one
   * reader's missing profile fields. Previously this route set no
   * Cache-Control at all, which left the decision to whatever default a
   * CDN or proxy in front of the app happened to apply.
   */
  return privateJson({
    sections,
    /** Categories we query for and that currently return nothing. */
    emptyCategories: empty,
    /** Null unless the user needs to fill something in to get recommendations. */
    recommendationPrompt,
    signedIn: Boolean(user),
  });
}
