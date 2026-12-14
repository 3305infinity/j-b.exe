import type { Prisma } from "@prisma/client";

import type { ExploreFilters } from "@/server/catalog/query";

/**
 * The Explore `where` clause.
 *
 * Kept in its own module, free of `server-only` and of any database handle,
 * so the clause can be built and asserted on by a plain Node test. The rule
 * it encodes is subtle enough to be worth testing directly:
 *
 *   **Unknown is not a match.** A listing whose employer stated no graduation
 *   batch is excluded by a batch filter rather than included "just in case",
 *   and a listing with no disclosed stipend is excluded by a stipend floor
 *   rather than treated as ₹0. Showing someone a role they cannot actually
 *   apply for is worse than showing them fewer roles.
 *
 * `degrees`/`branches` are the one exception, because a listing that
 * explicitly says "Any" really does match every selection.
 */

export const VISIBLE = ["NEW", "ACTIVE", "REOPENED"] as const;

/**
 * What the public can see: an open listing that has been published.
 *
 * Spread into facet and count queries that do not go through `buildWhere`,
 * so a draft never contributes to a number on a public page. A facet that
 * counted drafts would promise results the filter then could not deliver.
 */
export const VISIBLE_PUBLIC = {
  lifecycle: { in: VISIBLE as never },
  publication: "PUBLISHED" as never,
} as const;

function daysFromNow(days: number): Date {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
}

function daysAgo(days: number): Date {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
}

export function buildWhere(
  filters: ExploreFilters,
  /**
   * Ids from full-text search, when a query was given and resolved.
   *
   * `null` means "no search ran" — either there was no query, or it held
   * nothing searchable and the caller fell back to substring matching.
   * An empty array means "searched, found nothing", which must narrow to
   * zero rather than being ignored.
   */
  searchIds: string[] | null = null,
): Prisma.OpportunityWhereInput {
  const and: Prisma.OpportunityWhereInput[] = [
    { lifecycle: { in: (filters.lifecycles ?? VISIBLE) as never[] } },
    /*
     * Published only, and not negotiable by a filter.
     *
     * `publication` is deliberately not an `ExploreFilters` field: there is
     * no parameter a caller can send to see drafts, so a crafted query
     * string cannot reach half-written admin listings. The admin console
     * reads drafts through its own queries under `requireAdmin`, not
     * through this clause.
     *
     * Ingested rows were backfilled to PUBLISHED by the migration, so this
     * narrows nothing that was visible yesterday.
     */
    { publication: "PUBLISHED" as never },
  ];

  if (searchIds !== null) {
    and.push({ id: { in: searchIds } });
  } else if (filters.q) {
    // Fallback for a query full-text search could not parse — all
    // punctuation, or only stopwords. Substring matching is worse, but it
    // is better than returning nothing for a query the user can read words
    // in. The description is excluded here: an unindexed ILIKE over every
    // description would be a sequential scan of the whole catalog.
    and.push({
      OR: [
        { title: { contains: filters.q, mode: "insensitive" } },
        { company: { name: { contains: filters.q, mode: "insensitive" } } },
        { location: { contains: filters.q, mode: "insensitive" } },
        { skills: { hasSome: [filters.q] } },
      ],
    });
  }

  if (filters.types?.length) and.push({ type: { in: filters.types as never[] } });
  if (filters.modes?.length) and.push({ mode: { in: filters.modes as never[] } });
  if (filters.companySlug) and.push({ company: { slug: filters.companySlug } });

  if (filters.roleCategories?.length) {
    and.push({ roleCategory: { in: filters.roleCategories as never[] } });
  }

  /**
   * Exact country match, never a substring: "India" must not match
   * "Indiana". A listing whose country could not be resolved is excluded
   * rather than included hopefully — unknown is not a match.
   */
  if (filters.countries?.length) {
    and.push({ country: { in: filters.countries } });
  }

  /**
   * India-first location scope.
   *
   * `remote-india` is the one that needs care. A remote listing is **not**
   * evidence that the employer will hire from India — plenty are remote
   * within one country, or one timezone, or one right-to-work area.
   * Treating "remote" as "remote anywhere" would put roles in front of
   * Indian users that they cannot actually take, which is the same failure
   * as inventing an eligibility verdict.
   *
   * So this scope demands the employer's own words: the listing is remote
   * **and** names India, either in the parsed country or in the location
   * text it published. A remote role that says only "Remote" does not
   * qualify. That is deliberately strict, and it undercounts — the
   * alternative overcounts, and overcounting here wastes applications.
   */
  if (filters.scopes?.length) {
    /*
     * Several scopes are a union, not an intersection: ticking India and
     * Global asks for either, which is what a reader ticking two boxes
     * means every other time in this panel.
     *
     * Each scope becomes one self-contained clause so they can be OR-ed.
     * `remote-india` is the reason that matters — it is two conditions
     * (remote, and names India) that have to stay welded together. Pushed
     * as two separate `and` entries, as they were when only one scope
     * could be chosen, "remote" would leak out and apply to every other
     * selected scope, quietly turning India into remote-India.
     */
    const clauses = filters.scopes.map((scope): Prisma.OpportunityWhereInput => {
      if (scope === "india") return { country: "India" };

      if (scope === "global") {
        // Everything that is not India-based. Explicitly not "everything":
        // a user who picked Global is asking to look outside India.
        return { NOT: { country: "India" } };
      }

      return {
        AND: [
          { mode: "REMOTE" as never },
          {
            OR: [
              { country: "India" },
              /*
               * Substring matching on "india" also matches Indiana and
               * Indianapolis, so a remote role in the American Midwest
               * would be offered to someone filtering for roles open to
               * India. No row trips it today — the Indianapolis listings
               * in the catalogue are all on-site — but the filter would
               * be wrong the first time one of them went remote, and
               * silently so.
               *
               * Excluding the collision is enough: "Indiana" is the only
               * place name in common use that contains "India", and
               * "Indianapolis" contains "Indiana".
               */
              {
                AND: [
                  { location: { contains: "india", mode: "insensitive" } },
                  {
                    NOT: {
                      location: { contains: "indiana", mode: "insensitive" },
                    },
                  },
                ],
              },
            ],
          },
        ],
      };
    });

    and.push(clauses.length === 1 ? clauses[0]! : { OR: clauses });
  }

  if (filters.location) {
    and.push({ location: { contains: filters.location, mode: "insensitive" } });
  }

  if (filters.sources?.length) {
    and.push({ sources: { some: { sourceId: { in: filters.sources } } } });
  }

  if (filters.experienceLevels?.length) {
    and.push({ experienceLevel: { in: filters.experienceLevels as never[] } });
  }

  if (filters.noExperienceOnly) {
    and.push({ experienceLevel: "NONE" as never });
  }

  // A stated deadline only. A listing with none cannot be shown to close
  // within a window it never declared.
  if (filters.deadlineWithinDays !== undefined) {
    and.push({
      deadline: { not: null, lte: daysFromNow(filters.deadlineWithinDays) },
    });
  }

  if (filters.postedWithinDays !== undefined) {
    and.push({ postedAt: { not: null, gte: daysAgo(filters.postedWithinDays) } });
  }

  /* --- compensation: undisclosed never satisfies a floor --------------- */
  if (filters.paidOnly) {
    and.push({ intelligence: { compensationKind: "PAID" as never } });
  }

  if (filters.minMonthlyInr !== undefined) {
    and.push({
      intelligence: {
        compensationKind: "PAID" as never,
        monthlyInrMax: { not: null, gte: filters.minMonthlyInr },
      },
    });
  }

  if (filters.maxMonthlyInr !== undefined) {
    and.push({
      intelligence: {
        compensationKind: "PAID" as never,
        monthlyInrMin: { not: null, lte: filters.maxMonthlyInr },
      },
    });
  }

  /* --- eligibility: stated requirements only --------------------------- */
  if (filters.gradBatches?.length) {
    and.push({
      intelligence: { gradBatches: { hasSome: filters.gradBatches } },
    });
  }

  // "Any" genuinely matches everything, so it is included alongside the
  // specific selections.
  if (filters.degrees?.length) {
    and.push({
      intelligence: { degrees: { hasSome: [...filters.degrees, "Any"] } },
    });
  }
  if (filters.branches?.length) {
    and.push({
      intelligence: { branches: { hasSome: [...filters.branches, "Any"] } },
    });
  }

  /* --- skills: must be a stated requirement, never an inferred one ----- */
  if (filters.requiredSkillIds?.length) {
    for (const skillId of filters.requiredSkillIds) {
      and.push({
        intelligence: {
          skills: {
            some: {
              skillId,
              requirement: { in: ["REQUIRED", "PREFERRED"] as never[] },
            },
          },
        },
      });
    }
  }

  if (filters.extractedOnly) {
    and.push({
      intelligence: { status: { in: ["COMPLETE", "PARTIAL"] as never[] } },
    });
  }

  return { AND: and };
}

