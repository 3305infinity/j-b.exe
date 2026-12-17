import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";

import { salaryToBigInt, salaryToNumber } from "@/lib/salary";
import { getPrisma } from "@/server/db";
import { SKILLS } from "@/server/intelligence/taxonomy/skills";
import type {
  ExtractionStats,
  IntelligenceQuery,
  IntelligenceStore,
} from "@/server/intelligence/store/types";
import {
  unknownField,
  type Evidence,
  type ExtractedSkill,
  type ExtractionHistoryEntry,
  type ExtractionMethod,
  type JobIntelligence,
  type ReviewItem,
} from "@/server/intelligence/types";

/**
 * Postgres implementation of the intelligence store.
 *
 * Scalars live on JobIntelligence so they can be indexed and filtered;
 * ExtractedField carries the evidence for each one. Reading rebuilds the
 * `Evidence<T>` wrappers by joining the two, so callers see the same shape
 * the memory store returns.
 */

const METHOD_TO_DB: Record<ExtractionMethod, string> = {
  "source-field": "SOURCE_FIELD",
  pattern: "PATTERN",
  taxonomy: "TAXONOMY",
  llm: "LLM",
  inference: "INFERENCE",
};

const METHOD_FROM_DB: Record<string, ExtractionMethod> = {
  SOURCE_FIELD: "source-field",
  PATTERN: "pattern",
  TAXONOMY: "taxonomy",
  LLM: "llm",
  INFERENCE: "inference",
};

const KIND_TO_DB = {
  paid: "PAID",
  unpaid: "UNPAID",
  undisclosed: "UNDISCLOSED",
  "performance-based": "PERFORMANCE_BASED",
} as const;

const KIND_FROM_DB: Record<string, JobIntelligence["compensation"]["kind"]> = {
  PAID: "paid",
  UNPAID: "unpaid",
  UNDISCLOSED: "undisclosed",
  PERFORMANCE_BASED: "performance-based",
};

/** Fields whose evidence is persisted in ExtractedField. */
const EVIDENCE_FIELDS = [
  "gradBatches",
  "minCgpa",
  "maxBacklogs",
  "degrees",
  "branches",
  "minExperienceYears",
  "maxExperienceYears",
  "responsibilities",
  "qualifications",
  "requiredDocuments",
  "employmentType",
  "workMode",
  "location",
  "durationMonths",
  "deadline",
  "compensation",
] as const;

export class PrismaIntelligenceStore implements IntelligenceStore {
  private db: PrismaClient;

  constructor(client?: PrismaClient) {
    this.db = client ?? getPrisma();
  }

  /** Writes the skill taxonomy into the Skill table. Safe to re-run. */
  async seedSkills(): Promise<number> {
    for (const skill of SKILLS) {
      await this.db.skill.upsert({
        where: { id: skill.id },
        create: {
          id: skill.id,
          name: skill.name,
          category: skill.category,
          aliases: skill.aliases,
        },
        update: {
          name: skill.name,
          category: skill.category,
          aliases: skill.aliases,
        },
      });
    }
    return SKILLS.length;
  }

  async get(opportunityId: string): Promise<JobIntelligence | null> {
    const row = await this.db.jobIntelligence.findUnique({
      where: { opportunityId },
      include: { fields: true, skills: { include: { skill: true } } },
    });
    return row ? this.toDomain(row) : null;
  }

  /**
   * Intelligence for many listings in one query.
   *
   * The per-row `get` above is fine for a detail page and ruinous for a
   * list: the Discover endpoint builds ten shelves of eight cards, and
   * calling `get` for each one meant 80 sequential round trips to a pooler
   * in another region. Listings with no intelligence row are simply absent
   * from the map, which is what the callers already expect from `get`
   * returning null.
   */
  async getMany(
    opportunityIds: string[],
  ): Promise<Map<string, JobIntelligence>> {
    const map = new Map<string, JobIntelligence>();
    if (opportunityIds.length === 0) return map;

    const rows = await this.db.jobIntelligence.findMany({
      where: { opportunityId: { in: opportunityIds } },
      include: { fields: true, skills: { include: { skill: true } } },
    });

    for (const row of rows) map.set(row.opportunityId, this.toDomain(row));
    return map;
  }

  async list(
    query: IntelligenceQuery = {},
  ): Promise<{ items: JobIntelligence[]; total: number }> {
    const {
      limit = 25,
      offset = 0,
      status,
      belowVersion,
      requiredSkillIds,
      minMonthlyInr,
    } = query;

    const where: Prisma.JobIntelligenceWhereInput = {
      ...(status ? { status: status as never } : {}),
      ...(belowVersion !== undefined
        ? { extractionVersion: { lt: belowVersion } }
        : {}),
      // A listing with no normalised figure cannot be shown to clear a floor.
      ...(minMonthlyInr !== undefined
        ? { monthlyInrMax: { gte: minMonthlyInr } }
        : {}),
      ...(requiredSkillIds?.length
        ? {
            AND: requiredSkillIds.map((skillId) => ({
              skills: { some: { skillId, requirement: "REQUIRED" as never } },
            })),
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.db.jobIntelligence.findMany({
        where,
        orderBy: { extractedAt: "desc" },
        skip: offset,
        take: limit,
        include: { fields: true, skills: { include: { skill: true } } },
      }),
      this.db.jobIntelligence.count({ where }),
    ]);

    return { items: rows.map((r) => this.toDomain(r)), total };
  }

  async save(intel: JobIntelligence): Promise<void> {
    const scalars = {
      extractionVersion: intel.extractionVersion,
      status: intel.status as never,
      sourceDescription: intel.sourceDescription,
      descriptionHash: intel.descriptionHash,

      gradBatches: intel.eligibility.gradBatches.value ?? [],
      minCgpa: intel.eligibility.minCgpa.value,
      maxBacklogs: intel.eligibility.maxBacklogs.value,
      degrees: intel.eligibility.degrees.value ?? [],
      branches: intel.eligibility.branches.value ?? [],
      minExperienceYears: intel.eligibility.minExperienceYears.value,
      maxExperienceYears: intel.eligibility.maxExperienceYears.value,

      responsibilities: intel.responsibilities.value ?? [],
      qualifications: intel.qualifications.value ?? [],
      requiredDocuments: intel.requiredDocuments.value ?? [],
      employmentType: intel.employmentType.value,
      workMode: (intel.workMode.value ?? null) as never,
      location: intel.location.value,
      durationMonths: intel.durationMonths.value,
      deadline: intel.deadline.value ? new Date(intel.deadline.value) : null,

      compensationKind: KIND_TO_DB[intel.compensation.kind] as never,
      compensationRaw: intel.compensation.rawText,
      currency: intel.compensation.currency,
      salaryPeriod: intel.compensation.period,
      salaryMin: salaryToBigInt(intel.compensation.min),
      salaryMax: salaryToBigInt(intel.compensation.max),
      monthlyInrMin: salaryToBigInt(intel.compensation.monthlyInrMin),
      monthlyInrMax: salaryToBigInt(intel.compensation.monthlyInrMax),
      conversionRate: intel.compensation.conversionRate,
      conversionRateDate: intel.compensation.conversionRateDate,
      isApproximate: intel.compensation.isApproximate,

      applicationUrl: intel.applicationUrl,
      unknownFields: intel.unknownFields,
      overallConfidence: intel.overallConfidence,
      warnings: intel.warnings,
      pipeline: intel.pipeline,
      extractedAt: new Date(intel.extractedAt),
    };

    const allSkills = [
      ...intel.requiredSkills,
      ...intel.preferredSkills,
      ...intel.inferredSkills,
    ];

    // Read outside the transaction: the taxonomy is static, and holding a
    // transaction open across it would lengthen the window for no reason.
    const knownSkillIds =
      allSkills.length > 0
        ? new Set(
            (
              await this.db.skill.findMany({
                where: { id: { in: allSkills.map((s) => s.skillId) } },
                select: { id: true },
              })
            ).map((s) => s.id),
          )
        : new Set<string>();

    /*
     * Replacing evidence is delete-then-insert, which is only safe if no
     * other extraction of the same listing can interleave between the two
     * halves. It could, and it did: 1,235 saves failed on
     * `ExtractedField_jobIntelligenceId_fieldKey_key` because two workers
     * both deleted, then both inserted, and the second insert collided
     * with the first one's fresh rows.
     *
     * The whole replacement now runs in one transaction that begins by
     * taking a row lock on the JobIntelligence row. Concurrent saves for
     * the same listing serialise on that lock instead of racing; saves for
     * different listings are unaffected. It stays short — no network calls
     * and no model inference inside it.
     */
    await this.db.$transaction(async (tx) => {
      const row = await tx.jobIntelligence.upsert({
        where: { opportunityId: intel.opportunityId },
        create: { opportunityId: intel.opportunityId, ...scalars },
        update: scalars,
      });

      // The lock. Serialises any other save for this same listing.
      await tx.$queryRaw`SELECT id FROM "JobIntelligence" WHERE id = ${row.id} FOR UPDATE`;

      // Evidence and skills are fully replaced: a re-extraction supersedes
      // the previous one, and keeping stale evidence beside fresh values
      // would make the audit trail lie.
      await tx.extractedField.deleteMany({
        where: { jobIntelligenceId: row.id },
      });
      await tx.jobSkill.deleteMany({
        where: { jobIntelligenceId: row.id },
      });

      const evidenceRows = this.evidenceRowsFor(intel, row.id);
      if (evidenceRows.length > 0) {
        await tx.extractedField.createMany({ data: evidenceRows });
      }

      // Skills absent from the Skill table are skipped rather than
      // failing the save.
      const data = allSkills
        .filter((s) => knownSkillIds.has(s.skillId))
        .map((s) => ({
          jobIntelligenceId: row.id,
          skillId: s.skillId,
          requirement: s.requirement as never,
          matchedTerm: s.matchedTerm,
          snippet: s.snippet,
          confidence: s.confidence,
          method: METHOD_TO_DB[s.method] as never,
        }));

      if (data.length > 0) {
        await tx.jobSkill.createMany({ data, skipDuplicates: true });
      }
    });
  }

  private evidenceRowsFor(intel: JobIntelligence, jobIntelligenceId: string) {
    const source: Record<string, Evidence<unknown>> = {
      gradBatches: intel.eligibility.gradBatches,
      minCgpa: intel.eligibility.minCgpa,
      maxBacklogs: intel.eligibility.maxBacklogs,
      degrees: intel.eligibility.degrees,
      branches: intel.eligibility.branches,
      minExperienceYears: intel.eligibility.minExperienceYears,
      maxExperienceYears: intel.eligibility.maxExperienceYears,
      responsibilities: intel.responsibilities,
      qualifications: intel.qualifications,
      requiredDocuments: intel.requiredDocuments,
      employmentType: intel.employmentType,
      workMode: intel.workMode,
      location: intel.location,
      durationMonths: intel.durationMonths,
      deadline: intel.deadline,
      compensation: intel.compensationEvidence,
    };

    return EVIDENCE_FIELDS.map((key) => {
      const field = source[key];
      return {
        jobIntelligenceId,
        fieldKey: key,
        value: (field.value ?? null) as Prisma.InputJsonValue,
        snippet: field.snippet,
        charOffset: field.offset ?? null,
        confidence: field.confidence,
        method: METHOD_TO_DB[field.method] as never,
        assertion: field.assertion,
        note: field.note ?? null,
      };
    });
  }

  /** Rebuilds the domain shape from the scalar row plus its evidence rows. */
  private toDomain(row: {
    opportunityId: string;
    extractionVersion: number;
    status: string;
    sourceDescription: string | null;
    descriptionHash: string | null;
    compensationKind: string;
    compensationRaw: string | null;
    currency: string | null;
    salaryPeriod: string | null;
    // BIGINT columns. Converted at this boundary; see @/lib/salary.
    salaryMin: bigint | null;
    salaryMax: bigint | null;
    monthlyInrMin: bigint | null;
    monthlyInrMax: bigint | null;
    conversionRate: number | null;
    conversionRateDate: string | null;
    isApproximate: boolean;
    applicationUrl: string;
    unknownFields: string[];
    overallConfidence: number;
    warnings: string[];
    pipeline: string[];
    extractedAt: Date;
    fields: {
      fieldKey: string;
      value: Prisma.JsonValue;
      snippet: string | null;
      charOffset: number | null;
      confidence: number;
      method: string;
      assertion: string;
      note: string | null;
    }[];
    skills: {
      skillId: string;
      requirement: string;
      matchedTerm: string | null;
      snippet: string | null;
      confidence: number;
      method: string;
      skill: { name: string; category: string };
    }[];
  }): JobIntelligence {
    const byKey = new Map(row.fields.map((f) => [f.fieldKey, f]));

    const field = <T>(key: string): Evidence<T> => {
      const stored = byKey.get(key);
      if (!stored) return unknownField<T>();
      return {
        value: (stored.value as T) ?? null,
        snippet: stored.snippet,
        offset: stored.charOffset,
        confidence: stored.confidence,
        method: METHOD_FROM_DB[stored.method] ?? "pattern",
        assertion: stored.assertion === "inferred" ? "inferred" : "explicit",
        note: stored.note ?? undefined,
      };
    };

    const toSkill = (s: (typeof row.skills)[number]): ExtractedSkill => ({
      skillId: s.skillId,
      name: s.skill.name,
      category: s.skill.category,
      requirement: s.requirement as ExtractedSkill["requirement"],
      matchedTerm: s.matchedTerm,
      snippet: s.snippet,
      confidence: s.confidence,
      method: METHOD_FROM_DB[s.method] ?? "taxonomy",
    });

    return {
      opportunityId: row.opportunityId,
      extractionVersion: row.extractionVersion,
      status: row.status as JobIntelligence["status"],
      sourceDescription: row.sourceDescription,
      descriptionHash: row.descriptionHash,

      requiredSkills: row.skills.filter((s) => s.requirement === "REQUIRED").map(toSkill),
      preferredSkills: row.skills.filter((s) => s.requirement === "PREFERRED").map(toSkill),
      inferredSkills: row.skills.filter((s) => s.requirement === "INFERRED").map(toSkill),

      responsibilities: field<string[]>("responsibilities"),
      qualifications: field<string[]>("qualifications"),
      requiredDocuments: field<string[]>("requiredDocuments"),

      eligibility: {
        gradBatches: field<number[]>("gradBatches"),
        minCgpa: field<number>("minCgpa"),
        maxBacklogs: field<number>("maxBacklogs"),
        degrees: field<string[]>("degrees"),
        branches: field<string[]>("branches"),
        minExperienceYears: field<number>("minExperienceYears"),
        maxExperienceYears: field<number>("maxExperienceYears"),
      },

      employmentType: field<string>("employmentType"),
      workMode: field<"REMOTE" | "HYBRID" | "ONSITE">("workMode"),
      location: field<string>("location"),
      durationMonths: field<number>("durationMonths"),
      deadline: field<string>("deadline"),

      compensation: {
        kind: KIND_FROM_DB[row.compensationKind] ?? "undisclosed",
        rawText: row.compensationRaw,
        currency: row.currency,
        period: row.salaryPeriod as JobIntelligence["compensation"]["period"],
        min: salaryToNumber(row.salaryMin),
        max: salaryToNumber(row.salaryMax),
        monthlyInrMin: salaryToNumber(row.monthlyInrMin),
        monthlyInrMax: salaryToNumber(row.monthlyInrMax),
        conversionRate: row.conversionRate,
        conversionRateDate: row.conversionRateDate,
        isApproximate: row.isApproximate,
      },
      compensationEvidence: field<string>("compensation"),

      applicationUrl: row.applicationUrl,
      unknownFields: row.unknownFields,
      overallConfidence: row.overallConfidence,
      warnings: row.warnings,
      extractedAt: row.extractedAt.toISOString(),
      pipeline: row.pipeline,
    };
  }

  async delete(opportunityId: string): Promise<void> {
    await this.db.jobIntelligence.deleteMany({ where: { opportunityId } });
  }

  async findNeedingExtraction(
    currentVersion: number,
    limit = 100,
  ): Promise<string[]> {
    // Listings with no intelligence row at all, plus rows below the version.
    const missing = await this.db.opportunity.findMany({
      where: { intelligence: null },
      select: { id: true },
      take: limit,
    });

    const remaining = limit - missing.length;
    const stale =
      remaining > 0
        ? await this.db.jobIntelligence.findMany({
            where: { extractionVersion: { lt: currentVersion } },
            select: { opportunityId: true },
            take: remaining,
          })
        : [];

    return [...missing.map((m) => m.id), ...stale.map((s) => s.opportunityId)];
  }

  async stats(): Promise<ExtractionStats> {
    const [total, byStatusRows, byVersionRows, needingReview, aggregate] =
      await Promise.all([
        this.db.jobIntelligence.count(),
        this.db.jobIntelligence.groupBy({ by: ["status"], _count: true }),
        this.db.jobIntelligence.groupBy({
          by: ["extractionVersion"],
          _count: true,
        }),
        this.db.extractionReview.count({ where: { resolvedAt: null } }),
        this.db.jobIntelligence.aggregate({ _avg: { overallConfidence: true } }),
      ]);

    const byStatus: Record<string, number> = {};
    for (const row of byStatusRows) {
      byStatus[row.status] = row._count as unknown as number;
    }

    const byVersion: Record<string, number> = {};
    let maxVersion = 0;
    for (const row of byVersionRows) {
      byVersion[String(row.extractionVersion)] = row._count as unknown as number;
      maxVersion = Math.max(maxVersion, row.extractionVersion);
    }

    const stale = await this.db.jobIntelligence.count({
      where: { extractionVersion: { lt: maxVersion } },
    });

    const llmAssisted = await this.db.jobIntelligence.count({
      where: { pipeline: { has: "llm" } },
    });

    // Coverage is counted from the evidence rows, which is the honest measure
    // — a scalar column can be an empty array without a value behind it.
    // `value` is JSON and holds a literal null for "looked for, not found",
    // so coverage counts rows whose snippet or confidence shows a real hit
    // rather than filtering on JSON null, which Prisma types awkwardly.
    const coverageRows = await this.db.extractedField.groupBy({
      by: ["fieldKey"],
      where: { confidence: { gt: 0 } },
      _count: true,
    });

    const fieldCoverage: Record<string, number> = {};
    for (const row of coverageRows) {
      fieldCoverage[row.fieldKey] = row._count as unknown as number;
    }

    return {
      total,
      byStatus,
      byVersion,
      needingReview,
      stale,
      averageConfidence: Number(
        (aggregate._avg.overallConfidence ?? 0).toFixed(3),
      ),
      fieldCoverage,
      llmAssisted,
    };
  }

  async recordExtraction(entry: ExtractionHistoryEntry): Promise<void> {
    // Append-only: a re-extraction adds a row, it never updates one.
    await this.db.extractionHistory.create({
      data: {
        opportunityId: entry.opportunityId,
        extractionVersion: entry.extractionVersion,
        status: entry.status as never,
        descriptionHash: entry.descriptionHash,
        overallConfidence: entry.overallConfidence,
        outcome: entry.outcome,
        pipeline: entry.pipeline,
        llmFilled: entry.llmFilled,
        populatedFields: entry.populatedFields,
        trigger: entry.trigger,
        error: entry.error ?? null,
        warnings: entry.warnings,
        durationMs: entry.durationMs,
      },
    });
  }

  async listExtractionHistory(
    opportunityId: string,
    limit = 50,
  ): Promise<ExtractionHistoryEntry[]> {
    const rows = await this.db.extractionHistory.findMany({
      where: { opportunityId },
      orderBy: { createdAt: "asc" },
      take: limit,
    });

    return rows.map((row) => ({
      opportunityId: row.opportunityId,
      extractionVersion: row.extractionVersion,
      status: row.status as ExtractionHistoryEntry["status"],
      descriptionHash: row.descriptionHash,
      overallConfidence: row.overallConfidence,
      outcome: row.outcome,
      pipeline: row.pipeline,
      llmFilled: row.llmFilled,
      populatedFields: row.populatedFields,
      trigger: row.trigger,
      error: row.error,
      warnings: row.warnings,
      durationMs: row.durationMs,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async addToReviewQueue(item: ReviewItem): Promise<void> {
    const intel = await this.db.jobIntelligence.findUnique({
      where: { opportunityId: item.opportunityId },
      select: { id: true },
    });
    if (!intel) return;

    await this.db.extractionReview.upsert({
      where: { jobIntelligenceId: intel.id },
      create: {
        jobIntelligenceId: intel.id,
        opportunityId: item.opportunityId,
        reason: item.reason,
        confidence: item.confidence,
      },
      // Re-queueing an open item must not reset its age.
      update: {},
    });
  }

  async listReviewQueue(limit = 50): Promise<ReviewItem[]> {
    const rows = await this.db.extractionReview.findMany({
      where: { resolvedAt: null },
      orderBy: { confidence: "asc" },
      take: limit,
    });

    return rows.map((row) => ({
      opportunityId: row.opportunityId,
      reason: row.reason,
      confidence: row.confidence,
      createdAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
    }));
  }

  async resolveReview(opportunityId: string): Promise<void> {
    await this.db.extractionReview.updateMany({
      where: { opportunityId, resolvedAt: null },
      data: { resolvedAt: new Date() },
    });
  }
}
