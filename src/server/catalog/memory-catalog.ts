import type { MemoryIngestionStore } from "@/server/ingestion/store/memory-store";
import type { MemoryIntelligenceStore } from "@/server/intelligence/store/memory-store";
import type {
  CatalogJob,
  CatalogLifecycle,
  CatalogPage,
  CatalogQuery,
  CatalogRepository,
  CatalogStats,
} from "@/server/catalog/types";

/**
 * In-memory catalog, for running the product without a database.
 *
 * Reads the same two in-memory stores ingestion and extraction write to, so
 * the single-source-of-truth property holds here too — there is no third
 * copy of a job. Semantics match the Prisma implementation.
 *
 * This exists for development convenience. The integration suite deliberately
 * does NOT use it: Phase 7's guarantees are only meaningful against real
 * Postgres.
 */

const DEFAULT_LIFECYCLES: CatalogLifecycle[] = ["NEW", "ACTIVE", "REOPENED"];

export class MemoryCatalogRepository implements CatalogRepository {
  constructor(
    private readonly ingestion: MemoryIngestionStore,
    private readonly intelligence: MemoryIntelligenceStore,
  ) {}

  private async toCatalogJob(
    stored: Awaited<ReturnType<MemoryIngestionStore["listOpportunities"]>>[number],
  ): Promise<CatalogJob> {
    const normalized = this.ingestion.getNormalizedFor(stored.id);
    const intel = await this.intelligence.get(stored.id);
    const refs = this.ingestion.getSourceRefsFor(stored.id);

    return {
      id: stored.id,
      slug: stored.slug,
      title: stored.title,

      companyId: stored.companyId,
      companyName: stored.companyName,
      companySlug: stored.companySlug,
      companyMark: normalized?.companyMark ?? "??",

      type: stored.type,
      roleCategory: normalized?.roleCategory ?? "OTHER",

      location: stored.location,
      city: normalized?.city ?? null,
      country: normalized?.country ?? null,
      mode: normalized?.mode ?? "UNKNOWN",

      salaryMin: normalized?.salaryMin ?? null,
      salaryMax: normalized?.salaryMax ?? null,
      salaryCurrency: normalized?.salaryCurrency ?? null,
      salaryPeriod: normalized?.salaryPeriod ?? null,
      salaryRaw: normalized?.salaryRaw ?? null,

      skills: normalized?.skills ?? [],

      deadline: stored.deadline,
      postedAt: normalized?.postedAt ?? null,

      experienceLevel: normalized?.experienceLevel ?? "UNKNOWN",
      gradBatches: normalized?.gradBatches ?? [],
      degrees: normalized?.degrees ?? [],
      branches: normalized?.branches ?? [],

      descriptionText: normalized?.descriptionText ?? null,
      descriptionHtml: normalized?.descriptionHtml ?? null,

      applicationUrl: stored.applicationUrl,
      // The in-memory store has no link checker behind it, and saying
      // PENDING is honest: nothing has verified these.
      linkStatus: "PENDING",
      linkCheckedAt: null,
      linkFinalUrl: null,
      linkNote: null,

      lifecycle: stored.lifecycle,
      lastSeenAt: stored.lastSeenAt,
      lastVerifiedAt: stored.lastVerifiedAt,
      closedAt: stored.closedAt,
      contentHash: stored.contentHash,

      sources: refs.map((r) => ({
        sourceId: r.sourceId,
        externalId: r.externalId,
        externalUrl: r.externalUrl,
        isPrimary: r.isPrimary,
        firstSeenAt: r.firstSeenAt,
        lastSeenAt: r.lastSeenAt,
        disappearedAt: r.disappearedAt,
      })),

      intelligence: intel,
      intelligenceStatus: intel?.status ?? "NOT_EXTRACTED",

      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }

  private async all(): Promise<CatalogJob[]> {
    const stored = await this.ingestion.listOpportunities(10_000);
    return Promise.all(stored.map((s) => this.toCatalogJob(s)));
  }

  async getById(id: string): Promise<CatalogJob | null> {
    const stored = await this.ingestion.listOpportunities(10_000);
    const match = stored.find((s) => s.id === id);
    return match ? this.toCatalogJob(match) : null;
  }

  async getBySlug(slug: string): Promise<CatalogJob | null> {
    const stored = await this.ingestion.listOpportunities(10_000);
    const match = stored.find((s) => s.slug === slug);
    return match ? this.toCatalogJob(match) : null;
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

    let items = (await this.all()).filter((j) =>
      lifecycles.includes(j.lifecycle),
    );

    if (types?.length) items = items.filter((j) => types.includes(j.type));
    if (modes?.length) items = items.filter((j) => modes.includes(j.mode));
    if (companySlug) items = items.filter((j) => j.companySlug === companySlug);

    if (q) {
      const needle = q.toLowerCase();
      items = items.filter((j) =>
        [j.title, j.companyName, j.location ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(needle),
      );
    }

    if (extractedOnly) {
      items = items.filter(
        (j) =>
          j.intelligenceStatus === "COMPLETE" ||
          j.intelligenceStatus === "PARTIAL",
      );
    }

    if (requiredSkillIds?.length) {
      items = items.filter((j) =>
        requiredSkillIds.every((id) =>
          (j.intelligence?.requiredSkills ?? []).some((s) => s.skillId === id),
        ),
      );
    }

    items.sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "deadline") {
        return (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999");
      }
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    });

    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
      limit,
      offset,
      hasMore: offset + limit < items.length,
    };
  }

  async getSimilar(id: string, limit = 3): Promise<CatalogJob[]> {
    const job = await this.getById(id);
    if (!job) return [];

    return (await this.all())
      .filter(
        (other) =>
          other.id !== id &&
          DEFAULT_LIFECYCLES.includes(other.lifecycle) &&
          (other.type === job.type ||
            other.roleCategory === job.roleCategory ||
            other.companySlug === job.companySlug),
      )
      .slice(0, limit);
  }

  async stats(): Promise<CatalogStats> {
    const items = await this.all();

    const byLifecycle: Record<string, number> = {};
    const byType: Record<string, number> = {};
    const bySource: Record<string, number> = {};

    for (const job of items) {
      byLifecycle[job.lifecycle] = (byLifecycle[job.lifecycle] ?? 0) + 1;
      byType[job.type] = (byType[job.type] ?? 0) + 1;
      for (const ref of job.sources) {
        bySource[ref.sourceId] = (bySource[ref.sourceId] ?? 0) + 1;
      }
    }

    const extracted = items.filter((j) => j.intelligence !== null).length;

    return {
      total: items.length,
      byLifecycle,
      byType,
      bySource,
      awaitingExtraction: items.length - extracted,
      extracted,
      multiSource: items.filter((j) => j.sources.length > 1).length,
      companies: new Set(items.map((j) => j.companySlug)).size,
    };
  }

  async findNeedingExtraction(
    currentVersion: number,
    limit = 100,
  ): Promise<string[]> {
    const items = await this.all();
    return items
      .filter(
        (j) =>
          DEFAULT_LIFECYCLES.includes(j.lifecycle) &&
          (j.intelligence === null ||
            j.intelligence.extractionVersion < currentVersion),
      )
      .slice(0, limit)
      .map((j) => j.id);
  }

  async companies(): Promise<string[]> {
    return [...new Set((await this.all()).map((j) => j.companyName))].sort();
  }

  async locations(): Promise<string[]> {
    return [
      ...new Set(
        (await this.all()).map((j) => j.location).filter((l): l is string => Boolean(l)),
      ),
    ].sort();
  }

  async sources(): Promise<string[]> {
    return [
      ...new Set((await this.all()).flatMap((j) => j.sources.map((s) => s.sourceId))),
    ].sort();
  }
}
