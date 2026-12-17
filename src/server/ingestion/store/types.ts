import type { DedupeCandidate } from "@/server/ingestion/dedupe";
import type { NormalizedJob } from "@/server/ingestion/normalize";

/**
 * The persistence port the pipeline writes through.
 *
 * Two implementations exist: an in-memory store (default, used by tests and
 * by `npm run ingest` without a database) and a Prisma store. The pipeline
 * never imports Prisma directly, so the whole engine is testable without
 * Postgres.
 */

export type JobLifecycle =
  | "NEW"
  | "ACTIVE"
  | "CLOSED"
  | "EXPIRED"
  | "REOPENED";

export type SourceHealth = "HEALTHY" | "DEGRADED" | "FAILING" | "UNKNOWN";

export type SyncStatus =
  | "RUNNING"
  | "SUCCESS"
  | "PARTIAL"
  | "FAILED"
  /** No boards registered, so nothing was attempted. */
  | "UNCONFIGURED"
  /** Every board fetched cleanly but returned no listings. */
  | "EMPTY";

export interface StoredOpportunity {
  id: string;
  slug: string;
  title: string;
  companyId: string;
  companySlug: string;
  companyName: string;
  type: string;
  location: string | null;
  applicationUrl: string;
  lifecycle: JobLifecycle;
  contentHash: string | null;
  deadline: string | null;
  lastSeenAt: string;
  lastVerifiedAt: string;
  closedAt: string | null;
  reopenedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredSourceRef {
  id: string;
  opportunityId: string;
  sourceId: string;
  externalId: string;
  externalUrl: string;
  isPrimary: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  lastVerifiedAt: string;
  disappearedAt: string | null;
}

export interface SourceBoardRecord {
  id: string;
  sourceId: string;
  boardIdentifier: string;
  companyName?: string;
  enabled: boolean;
  consecutiveFailures: number;
  lastError?: string | null;
  lastSuccessfulSyncAt?: string | null;
  lastJobCount: number;
}

export interface SourceRecord {
  id: string;
  label: string;
  kind: string;
  enabled: boolean;
  syncIntervalMinutes: number;
  minRequestIntervalMs: number;
  maxItemsPerRun: number;
  health: SourceHealth;
  consecutiveFailures: number;
  lastSyncStartedAt?: string | null;
  lastSuccessfulSyncAt?: string | null;
  lastFailureAt?: string | null;
  lastError?: string | null;
  accessRequirement?: string | null;
  complianceNote?: string | null;
}

export interface SyncRunRecord {
  id: string;
  sourceId: string;
  status: SyncStatus;
  startedAt: string;
  finishedAt?: string | null;
  durationMs?: number | null;
  boardsAttempted: number;
  boardsSucceeded: number;
  itemsFetched: number;
  itemsRejected: number;
  itemsCreated: number;
  itemsUpdated: number;
  itemsUnchanged: number;
  itemsClosed: number;
  itemsReopened: number;
  duplicatesMerged: number;
  warnings: string[];
  error?: string | null;
}

export interface UpsertResult {
  opportunityId: string;
  outcome: "created" | "updated" | "unchanged" | "reopened";
  mergedInto?: string;
}

export interface DiscoveredCompanyInput {
  name: string;
  domain?: string;
  careersUrl: string;
  detectedAts?: string;
  detectedBoardId?: string;
  confidence: number;
  discoveredVia: string;
  evidence?: unknown;
}

export interface IngestionStore {
  /* --- registry --- */
  listSources(): Promise<SourceRecord[]>;
  getSource(sourceId: string): Promise<SourceRecord | null>;
  upsertSource(record: SourceRecord): Promise<void>;
  updateSourceHealth(
    sourceId: string,
    patch: Partial<
      Pick<
        SourceRecord,
        | "health"
        | "consecutiveFailures"
        | "lastSyncStartedAt"
        | "lastSuccessfulSyncAt"
        | "lastFailureAt"
        | "lastError"
        | "enabled"
      >
    >,
  ): Promise<void>;

  listBoards(sourceId: string): Promise<SourceBoardRecord[]>;
  addBoard(
    board: Omit<SourceBoardRecord, "id" | "consecutiveFailures" | "lastJobCount">,
  ): Promise<SourceBoardRecord>;
  updateBoard(
    boardId: string,
    patch: Partial<SourceBoardRecord>,
  ): Promise<void>;

  /* --- dedup --- */
  /** Candidates to match against. Scoped to a company when known. */
  getDedupeCandidates(companySlugs: string[]): Promise<DedupeCandidate[]>;
  /** Existing canonical id for a (source, externalId) pair. */
  findBySourceExternalId(
    sourceId: string,
    externalId: string,
  ): Promise<string | null>;

  /* --- write --- */
  upsertJob(input: {
    job: NormalizedJob;
    sourceId: string;
    /** Set when dedup matched an existing canonical opportunity. */
    mergeInto?: string;
    now: string;
  }): Promise<UpsertResult>;

  /**
   * Marks listings from this source that were not seen in this run.
   * Returns how many transitioned to CLOSED.
   */
  closeMissing(input: {
    sourceId: string;
    seenExternalIds: string[];
    now: string;
  }): Promise<number>;

  /**
   * How many of this source's listings are currently live.
   *
   * Read *before* ingesting, so the figure is the size of the catalogue
   * this run is about to judge rather than that plus whatever the run has
   * just added. Lives on the store because only the store can count rows;
   * what counts as too large a closure is the pipeline's judgement.
   */
  countLiveRefs(sourceId: string): Promise<number>;

  /**
   * How many live listings this run did not see — exactly the set
   * `closeMissing` would retire. Counted rather than inferred, because
   * subtracting what the feed returned from what is stored double-counts
   * every listing the run has just created.
   */
  countMissingRefs(sourceId: string, seenExternalIds: string[]): Promise<number>;

  /** Moves past-deadline listings to EXPIRED. Returns how many. */
  expirePastDeadline(now: string): Promise<number>;

  /* --- runs --- */
  startSyncRun(sourceId: string, now: string): Promise<SyncRunRecord>;
  /**
   * Closes out every run left RUNNING past the abandonment window, across
   * all sources. Returns how many were reaped.
   *
   * `startSyncRun` already reaps, but only for the source that is starting
   * — a source whose worker died and never ran again keeps its RUNNING row
   * indefinitely, and with it an unanswerable "when did this last sync?".
   * This is the sweep that does not depend on the source recovering.
   *
   * Optional: the in-memory store has no durable runs to strand.
   */
  reapAbandonedRuns?(now: string): Promise<number>;
  finishSyncRun(
    runId: string,
    patch: Partial<SyncRunRecord> & { status: SyncStatus },
  ): Promise<void>;
  listSyncRuns(limit?: number): Promise<SyncRunRecord[]>;
  log(
    runId: string,
    level: "debug" | "info" | "warn" | "error",
    message: string,
    context?: Record<string, unknown>,
  ): Promise<void>;

  /* --- discovery --- */
  /**
   * Record a lead, returning its id so the caller can promote it.
   *
   * It used to return void, which meant discovery could only ever fill a
   * table someone had to come and read: leads were verified and then sat
   * there, and nothing a discovery source found ever became a listing
   * without a human clicking. The id is what closes that loop.
   */
  /**
   * Record a lead, or refresh the one already filed for this careers URL.
   *
   * `previousEvidence` is what was on file *before* this call, so a caller
   * can tell a genuinely new observation from the same sweep running
   * again — which is how a rejected lead avoids being reconsidered every
   * cycle without anything having changed.
   */
  recordDiscoveredCompany(
    input: DiscoveredCompanyInput,
  ): Promise<{
    id: string;
    promotedAt: string | null;
    previousEvidence: unknown;
  }>;
  listDiscoveredCompanies(limit?: number): Promise<
    (DiscoveredCompanyInput & { id: string; promotedAt: string | null })[]
  >;
  /**
   * Register a discovered lead as a real board.
   *
   * Guarded: throws `PromotionBlockedError` unless the lead is an exact
   * match on an ATS with an approved access policy. `approvedBy` records
   * a named human confirming an ambiguous match — it can settle the match
   * grade, which is a question of fact a person can check, but never the
   * access policy, which is not theirs to waive.
   */
  promoteDiscoveredCompany(
    id: string,
    options?: { approvedBy?: string },
  ): Promise<SourceBoardRecord | null>;

  /* --- reads for the dashboard --- */
  countOpportunities(): Promise<{
    total: number;
    byLifecycle: Record<string, number>;
    bySource: Record<string, number>;
    multiSource: number;
  }>;
  listOpportunities(limit?: number): Promise<StoredOpportunity[]>;
}
