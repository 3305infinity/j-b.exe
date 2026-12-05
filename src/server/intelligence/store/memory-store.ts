import {
  isKnown,
  type ExtractionHistoryEntry,
  type JobIntelligence,
  type ReviewItem,
} from "@/server/intelligence/types";
import type {
  ExtractionStats,
  IntelligenceQuery,
  IntelligenceStore,
} from "@/server/intelligence/store/types";

/**
 * In-memory intelligence store.
 *
 * The default, and what the test suite runs against. Semantics match the
 * Prisma store exactly so a behaviour proven here holds for both.
 */
export class MemoryIntelligenceStore implements IntelligenceStore {
  private rows = new Map<string, JobIntelligence>();
  private review = new Map<string, ReviewItem>();
  private history: ExtractionHistoryEntry[] = [];

  async get(opportunityId: string): Promise<JobIntelligence | null> {
    return this.rows.get(opportunityId) ?? null;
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

    let items = [...this.rows.values()];

    if (status) items = items.filter((r) => r.status === status);
    if (belowVersion !== undefined) {
      items = items.filter((r) => r.extractionVersion < belowVersion);
    }

    if (requiredSkillIds?.length) {
      items = items.filter((r) =>
        requiredSkillIds.every((id) =>
          r.requiredSkills.some((s) => s.skillId === id),
        ),
      );
    }

    if (minMonthlyInr !== undefined) {
      // A listing with no figure cannot be shown to clear a floor.
      items = items.filter(
        (r) =>
          r.compensation.monthlyInrMax !== null &&
          r.compensation.monthlyInrMax >= minMonthlyInr,
      );
    }

    items.sort((a, b) => b.extractedAt.localeCompare(a.extractedAt));

    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
    };
  }

  async save(intelligence: JobIntelligence): Promise<void> {
    this.rows.set(intelligence.opportunityId, intelligence);
  }

  async delete(opportunityId: string): Promise<void> {
    this.rows.delete(opportunityId);
  }

  async findNeedingExtraction(
    currentVersion: number,
    limit = 100,
  ): Promise<string[]> {
    return [...this.rows.values()]
      .filter((r) => r.extractionVersion < currentVersion)
      .slice(0, limit)
      .map((r) => r.opportunityId);
  }

  async stats(): Promise<ExtractionStats> {
    const rows = [...this.rows.values()];

    const byStatus: Record<string, number> = {};
    const byVersion: Record<string, number> = {};
    const fieldCoverage: Record<string, number> = {};
    let confidenceTotal = 0;
    let llmAssisted = 0;

    const countField = (key: string, present: boolean) => {
      if (present) fieldCoverage[key] = (fieldCoverage[key] ?? 0) + 1;
    };

    for (const row of rows) {
      byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
      byVersion[String(row.extractionVersion)] =
        (byVersion[String(row.extractionVersion)] ?? 0) + 1;
      confidenceTotal += row.overallConfidence;
      if (row.pipeline.includes("llm")) llmAssisted++;

      countField("requiredSkills", row.requiredSkills.length > 0);
      countField("preferredSkills", row.preferredSkills.length > 0);
      countField("responsibilities", isKnown(row.responsibilities));
      countField("qualifications", isKnown(row.qualifications));
      countField("requiredDocuments", isKnown(row.requiredDocuments));
      countField("gradBatches", isKnown(row.eligibility.gradBatches));
      countField("minCgpa", isKnown(row.eligibility.minCgpa));
      countField("maxBacklogs", isKnown(row.eligibility.maxBacklogs));
      countField("degrees", isKnown(row.eligibility.degrees));
      countField("branches", isKnown(row.eligibility.branches));
      countField("durationMonths", isKnown(row.durationMonths));
      countField("deadline", isKnown(row.deadline));
      countField("workMode", isKnown(row.workMode));
      countField("compensation", row.compensation.kind !== "undisclosed");
    }

    const currentVersion = Math.max(
      0,
      ...rows.map((r) => r.extractionVersion),
    );

    return {
      total: rows.length,
      byStatus,
      byVersion,
      needingReview: [...this.review.values()].filter((r) => !r.resolvedAt)
        .length,
      stale: rows.filter((r) => r.extractionVersion < currentVersion).length,
      averageConfidence:
        rows.length > 0
          ? Number((confidenceTotal / rows.length).toFixed(3))
          : 0,
      fieldCoverage,
      llmAssisted,
    };
  }

  async recordExtraction(entry: ExtractionHistoryEntry): Promise<void> {
    this.history.push(entry);
  }

  async listExtractionHistory(
    opportunityId: string,
    limit = 50,
  ): Promise<ExtractionHistoryEntry[]> {
    return this.history
      .filter((h) => h.opportunityId === opportunityId)
      .slice(-limit);
  }

  async addToReviewQueue(item: ReviewItem): Promise<void> {
    const existing = this.review.get(item.opportunityId);
    // Re-queueing an unresolved item must not reset its age.
    if (existing && !existing.resolvedAt) return;
    this.review.set(item.opportunityId, item);
  }

  async listReviewQueue(limit = 50): Promise<ReviewItem[]> {
    return [...this.review.values()]
      .filter((r) => !r.resolvedAt)
      .sort((a, b) => a.confidence - b.confidence)
      .slice(0, limit);
  }

  async resolveReview(opportunityId: string): Promise<void> {
    const item = this.review.get(opportunityId);
    if (item) {
      this.review.set(opportunityId, {
        ...item,
        resolvedAt: new Date().toISOString(),
      });
    }
  }

  /** Test helper. */
  reset(): void {
    this.rows.clear();
    this.review.clear();
    this.history = [];
  }
}
