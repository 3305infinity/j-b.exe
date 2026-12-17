import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";

import { salaryToNumber } from "@/lib/salary";
import { getPrisma } from "@/server/db";
import { PrismaIntelligenceStore } from "@/server/intelligence/store/prisma-store";
import type {
  CatalogJob,
  CatalogLifecycle,
  CatalogPage,
  CatalogQuery,
  CatalogRepository,
  CatalogStats,
} from "@/server/catalog/types";

/**
 * Postgres-backed catalog.
 *
 * Reads the same `Opportunity` rows the ingestion engine writes, joined to
 * their `JobIntelligence`. No copy, no sync job, no second identity — the
 * job's id is the same value everywhere in the system.
 */

/** Closed and expired jobs are hidden unless asked for explicitly. */
const DEFAULT_LIFECYCLES: CatalogLifecycle[] = ["NEW", "ACTIVE", "REOPENED"];

const INCLUDE = {
  company: true,
  sources: { orderBy: { firstSeenAt: "asc" } },
} satisfies Prisma.OpportunityInclude;

/**
 * The two columns a list never renders.
 *
 * `descriptionHtml` and `descriptionText` average 12 KB per listing and
 * reach 2.4 MB on the worst row in this catalogue. `toCard` reads neither
 * — only the detail view does — so every list query was pulling several
 * megabytes across the pooler and discarding all of it. Measured: a
 * 50-row page took 2.0s with them and 0.9s without.
 *
 * Omitted by default for list reads; `getById`/`getBySlug`, which back the
 * detail page, keep them.
 */
const WITHOUT_DESCRIPTIONS = {
  descriptionHtml: true,
  descriptionText: true,
} satisfies Prisma.OpportunityOmit;

export class PrismaCatalogRepository implements CatalogRepository {
  private db: PrismaClient;
  private intelligence: PrismaIntelligenceStore;

  constructor(client?: PrismaClient) {
    this.db = client ?? getPrisma();
    this.intelligence = new PrismaIntelligenceStore(this.db);
  }

  /*
   * Everything this class returns is public.
   *
   * A draft is indistinguishable from a listing that does not exist: the
   * lookups below return `null` for one, which the detail route already
   * turns into a 404. Admin preview does not come through here — it reads
   * the row directly behind `requireAdmin`, so there is no "but the admin
   * needs it" exception for a public method to grow later.
   */
  async getById(id: string): Promise<CatalogJob | null> {
    const row = await this.db.opportunity.findFirst({
      where: { id, publication: "PUBLISHED" as never },
      include: INCLUDE,
    });
    if (!row) return null;
    return this.toCatalogJob(row, await this.intelligence.get(row.id));
  }

  /**
   * Many listings by id, in the order the ids were given.
   *
   * Two queries regardless of how many ids there are. The loop this
   * replaces — `getById` per id — cost two sequential round trips each, so
   * a page of eight was sixteen, and the Discover endpoint built ten such
   * pages: 160 round trips to a pooler in another region, which is where
   * its thirty-second response time came from.
   *
   * Order is restored from the input rather than left to the database,
   * because the caller has usually already decided it — by rank, or by the
   * company interleave — and a findMany would return rows in whatever
   * order Postgres finds convenient. Ids that no longer resolve are
   * dropped rather than left as holes.
   */
  async getManyByIds(
    ids: string[],
    options: { descriptions?: boolean } = {},
  ): Promise<CatalogJob[]> {
    if (ids.length === 0) return [];

    const [rows, intel] = await Promise.all([
      this.db.opportunity.findMany({
        where: { id: { in: ids }, publication: "PUBLISHED" as never },
        include: INCLUDE,
        // Defaults to omitting them: every caller of this method is
        // building a list of cards. The detail page does not come
        // through here.
        ...(options.descriptions ? {} : { omit: WITHOUT_DESCRIPTIONS }),
      }),
      this.intelligence.getMany(ids),
    ]);

    const byId = new Map(rows.map((row) => [row.id, row]));

    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [this.toCatalogJob(row, intel.get(id) ?? null)] : [];
    });
  }

  async getBySlug(slug: string): Promise<CatalogJob | null> {
    const row = await this.db.opportunity.findFirst({
      where: { slug, publication: "PUBLISHED" as never },
      include: INCLUDE,
    });
    if (!row) return null;
    return this.toCatalogJob(row, await this.intelligence.get(row.id));
  }

  async search(query: CatalogQuery = {}): Promise<CatalogPage> {
    const {
      limit = 25,
      offset = 0,
      q,
      types,
      modes,
      companySlug,
      requiredSkillIds,
      lifecycles = DEFAULT_LIFECYCLES,
      extractedOnly,
      sort = "recent",
    } = query;

    const where: Prisma.OpportunityWhereInput = {
      lifecycle: { in: lifecycles as never[] },
      // Drafts and archived listings are never public. See the note in
      // `buildWhere` — no query parameter can relax this.
      publication: "PUBLISHED" as never,
      ...(types?.length ? { type: { in: types as never[] } } : {}),
      ...(modes?.length ? { mode: { in: modes as never[] } } : {}),
      ...(companySlug ? { company: { slug: companySlug } } : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" } },
              { company: { name: { contains: q, mode: "insensitive" } } },
              { location: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(extractedOnly
        ? { intelligence: { status: { in: ["COMPLETE", "PARTIAL"] as never[] } } }
        : {}),
      // Skill filtering requires extracted intelligence, so it implies it.
      ...(requiredSkillIds?.length
        ? {
            intelligence: {
              AND: requiredSkillIds.map((skillId) => ({
                skills: {
                  some: { skillId, requirement: "REQUIRED" as never },
                },
              })),
            },
          }
        : {}),
    };

    const orderBy: Prisma.OpportunityOrderByWithRelationInput =
      sort === "deadline"
        ? { deadline: "asc" }
        : sort === "title"
          ? { title: "asc" }
          : { lastSeenAt: "desc" };

    const [rows, total] = await Promise.all([
      this.db.opportunity.findMany({
        where,
        orderBy,
        skip: offset,
        take: limit,
        include: INCLUDE,
      }),
      this.db.opportunity.count({ where }),
    ]);

    // One batched intelligence read rather than one per row.
    const intel = await this.intelligenceFor(rows.map((r) => r.id));

    return {
      items: rows.map((row) => this.toCatalogJob(row, intel.get(row.id) ?? null)),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
    };
  }

  /** One query for the whole page, not one per row. */
  private async intelligenceFor(ids: string[]) {
    return this.intelligence.getMany(ids);
  }

  async getSimilar(id: string, limit = 3): Promise<CatalogJob[]> {
    const job = await this.db.opportunity.findUnique({
      where: { id },
      select: { id: true, type: true, companyId: true, roleCategory: true },
    });
    if (!job) return [];

    const rows = await this.db.opportunity.findMany({
      where: {
        id: { not: id },
        lifecycle: { in: DEFAULT_LIFECYCLES as never[] },
        publication: "PUBLISHED" as never,
        OR: [
          { type: job.type },
          { roleCategory: job.roleCategory },
          { companyId: job.companyId },
        ],
      },
      orderBy: { lastSeenAt: "desc" },
      take: limit,
      include: INCLUDE,
    });

    const intel = await this.intelligenceFor(rows.map((r) => r.id));
    return rows.map((row) => this.toCatalogJob(row, intel.get(row.id) ?? null));
  }

  async stats(): Promise<CatalogStats> {
    const [
      total,
      byLifecycleRows,
      byTypeRows,
      bySourceRows,
      extracted,
      companies,
    ] = await Promise.all([
      this.db.opportunity.count(),
      this.db.opportunity.groupBy({ by: ["lifecycle"], _count: true }),
      this.db.opportunity.groupBy({ by: ["type"], _count: true }),
      this.db.opportunitySource.groupBy({ by: ["sourceId"], _count: true }),
      this.db.jobIntelligence.count(),
      this.db.company.count(),
    ]);

    const multiSourceRows = await this.db.opportunitySource.groupBy({
      by: ["opportunityId"],
      _count: { sourceId: true },
      having: { sourceId: { _count: { gt: 1 } } },
    });

    const toRecord = <T extends { _count: unknown }>(
      rows: T[],
      key: keyof T,
    ): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const row of rows) {
        out[String(row[key])] = row._count as unknown as number;
      }
      return out;
    };

    return {
      total,
      byLifecycle: toRecord(byLifecycleRows, "lifecycle" as never),
      byType: toRecord(byTypeRows, "type" as never),
      bySource: toRecord(bySourceRows, "sourceId" as never),
      awaitingExtraction: total - extracted,
      extracted,
      multiSource: multiSourceRows.length,
      companies,
    };
  }

  /**
   * Jobs needing extraction: no intelligence row at all, or one produced by
   * an older extractor. Ordered oldest-seen first so a backlog drains in a
   * predictable order.
   */
  /**
   * Listings whose intelligence is missing, outdated, or built from a
   * description that has since changed.
   *
   * The third condition is the one that used to be absent, and its absence
   * was expensive. When the SmartRecruiters connector began fetching job
   * descriptions it had previously skipped, 603 listings gained a full
   * description — and not one of them was ever re-extracted. They already
   * had an intelligence row at the current version, so the old query
   * considered them done, and they kept serving the empty extraction built
   * from no description at all.
   *
   * Raw SQL because this compares two columns against each other, which
   * Prisma's `where` cannot express. The hash is recomputed in Postgres
   * exactly as `hashDescription` computes it in TypeScript — sha256 of the
   * description, hex, first 32 characters — so a mismatch means the text
   * genuinely changed.
   *
   * This only *selects* candidates. The authoritative comparison still
   * happens in the extraction pipeline, which records `skipped-unchanged`
   * for anything that turns out not to have moved.
   */
  async findNeedingExtraction(
    currentVersion: number,
    limit = 100,
  ): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ id: string }[]>`
      SELECT o.id
      FROM "Opportunity" o
      LEFT JOIN "JobIntelligence" ji ON ji."opportunityId" = o.id
      WHERE o.lifecycle::text = ANY(${DEFAULT_LIFECYCLES}::text[])
        AND (
          ji.id IS NULL
          OR ji."extractionVersion" < ${currentVersion}
          OR ji."descriptionHash" IS DISTINCT FROM substring(
               encode(
                 sha256(convert_to(coalesce(o."descriptionText", ''), 'UTF8')),
                 'hex'
               ) from 1 for 32
             )
        )
      ORDER BY o."createdAt" ASC
      LIMIT ${limit}
    `;
    return rows.map((r) => r.id);
  }

  async companies(): Promise<string[]> {
    const rows = await this.db.company.findMany({
      select: { name: true },
      orderBy: { name: "asc" },
    });
    return rows.map((r) => r.name);
  }

  async locations(): Promise<string[]> {
    const rows = await this.db.opportunity.findMany({
      where: { location: { not: null } },
      select: { location: true },
      distinct: ["location"],
      orderBy: { location: "asc" },
      take: 500,
    });
    return rows.map((r) => r.location!).filter(Boolean);
  }

  async sources(): Promise<string[]> {
    const rows = await this.db.opportunitySource.findMany({
      select: { sourceId: true },
      distinct: ["sourceId"],
    });
    return rows.map((r) => r.sourceId).sort();
  }

  /* ------------------------------------------------------------------ */

  private toCatalogJob(
    row: Omit<
      Prisma.OpportunityGetPayload<{ include: typeof INCLUDE }>,
      "descriptionHtml" | "descriptionText"
    > & { descriptionHtml?: string | null; descriptionText?: string | null },
    intelligence: CatalogJob["intelligence"],
  ): CatalogJob {
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,

      companyId: row.companyId,
      companyName: row.company.name,
      companySlug: row.company.slug,
      companyMark: row.company.mark,

      type: row.type,
      roleCategory: row.roleCategory,

      location: row.location,
      city: row.city,
      country: row.country,
      mode: row.mode,

      // BIGINT columns; the catalog shape and every consumer use number.
      salaryMin: salaryToNumber(row.salaryMin),
      salaryMax: salaryToNumber(row.salaryMax),
      salaryCurrency: row.salaryCurrency,
      salaryPeriod: row.salaryPeriod,
      salaryRaw: row.salaryRaw,

      skills: row.skills,

      deadline: row.deadline?.toISOString() ?? null,
      postedAt: row.postedAt?.toISOString() ?? null,

      experienceLevel: row.experienceLevel,
      gradBatches: row.gradBatches,
      degrees: row.degrees,
      branches: row.branches,

      /*
       * Null when this row came from a list query that omitted them. A
       * card never reads these; the detail view fetches through
       * `getById`/`getBySlug`, which keep them.
       */
      descriptionText: row.descriptionText ?? null,
      descriptionHtml: row.descriptionHtml ?? null,

      applicationUrl: row.applicationUrl,
      linkStatus: row.linkStatus,
      linkCheckedAt: row.linkCheckedAt?.toISOString() ?? null,
      linkFinalUrl: row.linkFinalUrl,
      linkNote: row.linkNote,

      lifecycle: row.lifecycle as CatalogLifecycle,
      lastSeenAt: row.lastSeenAt.toISOString(),
      lastVerifiedAt: row.lastVerifiedAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
      contentHash: row.contentHash,

      sources: row.sources.map((s) => ({
        sourceId: s.sourceId,
        externalId: s.externalId,
        externalUrl: s.externalUrl,
        isPrimary: s.isPrimary,
        firstSeenAt: s.firstSeenAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
        disappearedAt: s.disappearedAt?.toISOString() ?? null,
      })),

      intelligence,
      // "Not extracted yet" is a normal state, distinct from a failure.
      intelligenceStatus: intelligence?.status ?? "NOT_EXTRACTED",

      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
