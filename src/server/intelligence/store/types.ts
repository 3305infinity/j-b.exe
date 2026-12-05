import type {
  ExtractionHistoryEntry,
  JobIntelligence,
  ReviewItem,
} from "@/server/intelligence/types";

/**
 * Persistence port for the intelligence layer.
 *
 * Mirrors the ingestion engine's design: an in-memory implementation the test
 * suite runs against, and a Prisma implementation with identical semantics.
 */

export interface IntelligenceQuery {
  limit?: number;
  offset?: number;
  status?: JobIntelligence["status"];
  /** Only rows produced by an older extractor. Drives reprocessing. */
  belowVersion?: number;
  /** Filter to listings requiring any of these canonical skill ids. */
  requiredSkillIds?: string[];
  /** Minimum normalised monthly INR. Listings with no figure are excluded. */
  minMonthlyInr?: number;
}

export interface ExtractionStats {
  total: number;
  byStatus: Record<string, number>;
  byVersion: Record<string, number>;
  needingReview: number;
  /** Rows at an older extraction version. */
  stale: number;
  averageConfidence: number;
  /** How often each field was successfully populated. */
  fieldCoverage: Record<string, number>;
  llmAssisted: number;
}

export interface IntelligenceStore {
  get(opportunityId: string): Promise<JobIntelligence | null>;
  /** Returns rows plus the unpaginated total, for pagination headers. */
  list(
    query?: IntelligenceQuery,
  ): Promise<{ items: JobIntelligence[]; total: number }>;
  save(intelligence: JobIntelligence): Promise<void>;
  delete(opportunityId: string): Promise<void>;

  /** Opportunity ids with no intelligence row, or a stale one. */
  findNeedingExtraction(
    currentVersion: number,
    limit?: number,
  ): Promise<string[]>;

  stats(): Promise<ExtractionStats>;

  /** Append-only. Never overwrites an earlier attempt. */
  recordExtraction(entry: ExtractionHistoryEntry): Promise<void>;
  listExtractionHistory(
    opportunityId: string,
    limit?: number,
  ): Promise<ExtractionHistoryEntry[]>;

  addToReviewQueue(item: ReviewItem): Promise<void>;
  listReviewQueue(limit?: number): Promise<ReviewItem[]>;
  resolveReview(opportunityId: string): Promise<void>;
}
