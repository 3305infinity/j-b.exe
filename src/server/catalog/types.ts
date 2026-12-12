import type { JobIntelligence } from "@/server/intelligence/types";

/**
 * The unified catalog — the product's read side.
 *
 * ## The two-store problem, and how it is resolved
 *
 * Ingestion writes canonical `Opportunity` rows. Intelligence writes
 * `JobIntelligence` rows keyed by `opportunityId`. In Postgres these are
 * already *one* table and a foreign key — there was never a second copy of a
 * job. What was missing was a read path: the product read from a separate
 * in-memory array that nothing populated, so ingested jobs never surfaced.
 *
 * This module is that read path. It reads the same rows ingestion writes,
 * joined to their intelligence, and is the only thing the product APIs talk
 * to. There is no second mutable job record to keep in sync — a job has one
 * identity (`Opportunity.id`) across ingestion, intelligence and the product.
 *
 * Writes still go through the existing `IngestionStore`, untouched. This
 * interface is deliberately read-only.
 */

export type CatalogLifecycle =
  | "NEW"
  | "ACTIVE"
  | "CLOSED"
  | "EXPIRED"
  | "REOPENED";

/** One source's reference to a job. A job can have several. */
export interface CatalogSourceRef {
  sourceId: string;
  externalId: string;
  externalUrl: string;
  isPrimary: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  disappearedAt: string | null;
}

/** A job as the product sees it: ingestion facts plus extracted intelligence. */
export interface CatalogJob {
  id: string;
  slug: string;
  title: string;

  companyId: string;
  companyName: string;
  companySlug: string;
  companyMark: string;

  type: string;
  roleCategory: string;

  location: string | null;
  city: string | null;
  country: string | null;
  mode: string;

  /** Exactly as the source stated it. Never inferred. */
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryRaw: string | null;

  skills: string[];

  deadline: string | null;
  postedAt: string | null;

  experienceLevel: string;
  gradBatches: number[];
  degrees: string[];
  branches: string[];

  /** The original description, preserved. */
  descriptionText: string | null;
  descriptionHtml: string | null;

  /** Always the source's own URL. Never synthesised. */
  applicationUrl: string;

  /** Whether that URL still reaches this posting. See server/links. */
  linkStatus: string;
  linkCheckedAt: string | null;
  linkFinalUrl: string | null;
  linkNote: string | null;

  lifecycle: CatalogLifecycle;
  lastSeenAt: string;
  lastVerifiedAt: string;
  closedAt: string | null;
  contentHash: string | null;

  /** Every source that reported this job. */
  sources: CatalogSourceRef[];

  /**
   * Extraction state. `null` when extraction has not run yet — which is a
   * normal state, not an error: the job is still in the catalog and still
   * applyable.
   */
  intelligence: JobIntelligence | null;
  intelligenceStatus:
    | "PENDING"
    | "PROCESSING"
    | "COMPLETE"
    | "PARTIAL"
    | "FAILED"
    | "NEEDS_REVIEW"
    | "NOT_EXTRACTED";

  createdAt: string;
  updatedAt: string;
}

export interface CatalogQuery {
  limit?: number;
  offset?: number;
  /** Free-text over title, company and location. */
  q?: string;
  types?: string[];
  modes?: string[];
  companySlug?: string;
  /** Canonical skill ids the job must REQUIRE. Needs extracted intelligence. */
  requiredSkillIds?: string[];
  /** Defaults to excluding CLOSED and EXPIRED. */
  lifecycles?: CatalogLifecycle[];
  /** Only jobs whose extraction has finished. */
  extractedOnly?: boolean;
  sort?: "recent" | "deadline" | "title" | "relevance";
}

export interface CatalogPage {
  items: CatalogJob[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  /**
   * The free-text search hit its id ceiling, so `total` is the size of the
   * best-ranked slice rather than of every match in the catalog.
   *
   * Carried all the way to the UI deliberately. Without it the page says
   * "1,000 opportunities" for a query that matches four thousand, which
   * reads as a complete answer and is not one.
   */
  searchTruncated?: boolean;
}

export interface CatalogStats {
  total: number;
  byLifecycle: Record<string, number>;
  byType: Record<string, number>;
  bySource: Record<string, number>;
  /** Jobs with no intelligence row yet. */
  awaitingExtraction: number;
  extracted: number;
  multiSource: number;
  companies: number;
}

/**
 * Read-only access to the unified catalog.
 *
 * Every method is async because the real implementation is a database. The
 * in-memory implementation matches the signature so callers never branch.
 */
export interface CatalogRepository {
  getById(id: string): Promise<CatalogJob | null>;
  getBySlug(slug: string): Promise<CatalogJob | null>;
  search(query?: CatalogQuery): Promise<CatalogPage>;
  getSimilar(id: string, limit?: number): Promise<CatalogJob[]>;
  stats(): Promise<CatalogStats>;

  /** Ids with no intelligence row, or one below `currentVersion`. */
  findNeedingExtraction(
    currentVersion: number,
    limit?: number,
  ): Promise<string[]>;

  /** Distinct values for filter UIs. */
  companies(): Promise<string[]>;
  locations(): Promise<string[]>;
  sources(): Promise<string[]>;
}
