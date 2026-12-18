import "server-only";

import type { PrismaClient } from "@prisma/client";

import { getPrisma } from "@/server/db";
import { recognitionFrom, UNKNOWN_RECOGNITION } from "@/server/highlights/recognition";
import { HACKATHON_TYPES } from "@/server/highlights/score";
import type { RecognitionSignal, ScoreInput } from "@/server/highlights/types";

/**
 * Turning catalogue rows into things the scorers can read.
 *
 * The scorers are pure and know nothing about Prisma; this is the only file
 * that bridges the two. It is also where the N+1 risk lives, so both of the
 * expensive facts — recognition per company, and the listing fields — are
 * gathered for the whole candidate set in a fixed number of queries
 * regardless of how many listings are being scored.
 */

/**
 * Sources whose contents a human reviews, rather than a crawler collecting
 * whatever a board returned.
 *
 * Kept as data rather than inferred, and small on purpose: being on one of
 * these is somebody else's editorial judgement that we are citing, so the
 * list may only contain sources where that is actually true. The Simplify
 * feeds are maintained lists with contribution review; an ATS crawl is not.
 */
const CURATED_SOURCES = new Set(["simplifyinternships", "simplifynewgrad"]);

/**
 * Recognition facts for many companies in two queries.
 *
 * The first counts distinct sources and first-seen date per company; the
 * second counts live listings. Both are grouped aggregates rather than
 * per-company lookups, because this runs over every candidate on the page.
 */
export async function recognitionFor(
  companyIds: readonly string[],
  db: PrismaClient = getPrisma(),
  now = new Date(),
): Promise<Map<string, RecognitionSignal>> {
  const out = new Map<string, RecognitionSignal>();
  if (companyIds.length === 0) return out;

  const ids = [...new Set(companyIds)];

  const rows = await db.$queryRaw<
    {
      companyId: string;
      distinctSources: bigint;
      liveListings: bigint;
      firstSeen: Date | null;
      hasDomain: boolean;
      curatedSources: string[];
    }[]
  >`
    SELECT c.id                                           AS "companyId",
           count(DISTINCT s."sourceId")                   AS "distinctSources",
           count(DISTINCT o.id) FILTER (
             WHERE o."lifecycle" IN ('NEW','ACTIVE','REOPENED')
               AND o."publication" = 'PUBLISHED'
           )                                              AS "liveListings",
           min(o."createdAt")                             AS "firstSeen",
           bool_or(c.website IS NOT NULL OR c.domain IS NOT NULL) AS "hasDomain",
           coalesce(array_agg(DISTINCT s."sourceId"), ARRAY[]::text[]) AS "curatedSources"
    FROM "Company" c
    LEFT JOIN "Opportunity" o ON o."companyId" = c.id
    LEFT JOIN "OpportunitySource" s ON s."opportunityId" = o.id
    WHERE c.id = ANY(${ids}::text[])
    GROUP BY c.id
  `;

  for (const r of rows) {
    const daysPresent = r.firstSeen
      ? Math.max(0, (now.getTime() - r.firstSeen.getTime()) / 86_400_000)
      : 0;

    out.set(
      r.companyId,
      recognitionFrom({
        distinctSources: Number(r.distinctSources),
        liveListings: Number(r.liveListings),
        daysPresent,
        hasOwnDomain: Boolean(r.hasDomain),
        curated: r.curatedSources.some((s) => CURATED_SOURCES.has(s)),
      }),
    );
  }

  for (const id of ids) {
    if (!out.has(id)) out.set(id, UNKNOWN_RECOGNITION);
  }

  return out;
}

/** The listing fields the scorers read, for a set of ids. */
export async function scoreInputsFor(
  opportunityIds: readonly string[],
  db: PrismaClient = getPrisma(),
  now = new Date(),
): Promise<ScoreInput[]> {
  if (opportunityIds.length === 0) return [];

  const rows = await db.opportunity.findMany({
    where: { id: { in: [...new Set(opportunityIds)] } },
    select: {
      id: true,
      title: true,
      type: true,
      companyId: true,
      country: true,
      location: true,
      mode: true,
      postedAt: true,
      createdAt: true,
      deadline: true,
      lifecycle: true,
      publication: true,
      linkStatus: true,
      applicationUrl: true,
      gradBatches: true,
      degrees: true,
      skills: true,
      company: { select: { name: true } },
      intelligence: {
        select: { compensationKind: true, compensationRaw: true },
      },
    },
  });

  /*
   * Descriptions are fetched separately, and only for the listings whose
   * scorer actually parses one.
   *
   * Measured, not guessed: selecting `descriptionText` for a 300-listing
   * pool pulled 1.4 MiB and took 3.1 s of a 3.2 s query, against 109 ms for
   * the same rows without it. Only the hackathon strategy reads the text —
   * to find a stated prize and to judge completeness — and hackathons are
   * ~1.5% of the catalogue, so the whole cost was being paid for nothing.
   *
   * The consequence is that `descriptionText` is null on a row whose
   * strategy never reads it. That is safe only because no scorer treats a
   * null description as evidence of a *missing* description: the internship
   * strategy has no completeness factor at all. Anything added later that
   * reads this field for a job must widen this query first.
   */
  const needsDescription = rows
    .filter((r) => HACKATHON_TYPES.includes(r.type))
    .map((r) => r.id);

  const descriptions = new Map<string, string | null>();
  if (needsDescription.length > 0) {
    const texts = await db.opportunity.findMany({
      where: { id: { in: needsDescription } },
      select: { id: true, descriptionText: true },
    });
    for (const t of texts) descriptions.set(t.id, t.descriptionText);
  }

  const recognition = await recognitionFor(
    rows.map((r) => r.companyId),
    db,
    now,
  );

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    type: r.type,
    companyName: r.company.name,
    country: r.country,
    location: r.location,
    mode: r.mode,
    postedAt: r.postedAt,
    createdAt: r.createdAt,
    deadline: r.deadline,
    lifecycle: r.lifecycle,
    publication: r.publication,
    linkStatus: r.linkStatus,
    applicationUrl: r.applicationUrl,
    compensationKind: r.intelligence?.compensationKind ?? null,
    compensationRaw: r.intelligence?.compensationRaw ?? null,
    descriptionText: descriptions.get(r.id) ?? null,
    gradBatches: r.gradBatches,
    degrees: r.degrees,
    skills: r.skills,
    recognition: recognition.get(r.companyId) ?? UNKNOWN_RECOGNITION,
  }));
}
