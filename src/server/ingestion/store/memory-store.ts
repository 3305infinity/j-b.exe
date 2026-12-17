import { randomUUID } from "node:crypto";

import { SOURCE_CATALOG } from "@/lib/sources/catalog";
import {
  promotionGuard,
  PromotionBlockedError,
} from "@/server/discovery/leads";
import type { DedupeCandidate } from "@/server/ingestion/dedupe";
import type { NormalizedJob } from "@/server/ingestion/normalize";
import type {
  DiscoveredCompanyInput,
  IngestionStore,
  SourceBoardRecord,
  SourceRecord,
  StoredOpportunity,
  StoredSourceRef,
  SyncRunRecord,
  SyncStatus,
  UpsertResult,
} from "@/server/ingestion/store/types";

/**
 * In-memory implementation of the persistence port.
 *
 * This is the default store, and the one the test suite runs against. It
 * implements the same lifecycle and dedup semantics as the Prisma store, so
 * a behaviour verified here is a behaviour verified for both.
 */
export class MemoryIngestionStore implements IngestionStore {
  private sources = new Map<string, SourceRecord>();
  private boards = new Map<string, SourceBoardRecord>();
  private opportunities = new Map<string, StoredOpportunity>();
  private sourceRefs = new Map<string, StoredSourceRef>();
  private runs = new Map<string, SyncRunRecord>();
  private logs: {
    runId: string;
    level: string;
    message: string;
    context?: Record<string, unknown>;
    at: string;
  }[] = [];
  private discovered = new Map<
    string,
    DiscoveredCompanyInput & { id: string; promotedAt: string | null }
  >();
  private rawPayloads = new Map<string, unknown>();

  constructor(seedFromCatalog = true) {
    if (seedFromCatalog) this.seed();
  }

  /** Registry rows mirror the catalog so a fresh store is usable. */
  private seed(): void {
    for (const meta of SOURCE_CATALOG) {
      this.sources.set(meta.id, {
        id: meta.id,
        label: meta.label,
        kind: meta.kind,
        enabled: meta.enabledByDefault,
        syncIntervalMinutes: meta.defaultSyncIntervalMinutes,
        minRequestIntervalMs: meta.minRequestIntervalMs,
        maxItemsPerRun: meta.defaultMaxItemsPerRun ?? 2000,
        health: "UNKNOWN",
        consecutiveFailures: 0,
        accessRequirement: meta.accessRequirement,
        complianceNote: meta.complianceNote,
      });
    }
  }

  /* ------------------------------ registry ------------------------------ */

  async listSources(): Promise<SourceRecord[]> {
    return [...this.sources.values()];
  }

  async getSource(sourceId: string): Promise<SourceRecord | null> {
    return this.sources.get(sourceId) ?? null;
  }

  async upsertSource(record: SourceRecord): Promise<void> {
    this.sources.set(record.id, { ...record });
  }

  async updateSourceHealth(
    sourceId: string,
    patch: Partial<SourceRecord>,
  ): Promise<void> {
    const existing = this.sources.get(sourceId);
    if (existing) this.sources.set(sourceId, { ...existing, ...patch });
  }

  async listBoards(sourceId: string): Promise<SourceBoardRecord[]> {
    return [...this.boards.values()].filter((b) => b.sourceId === sourceId);
  }

  async addBoard(
    board: Omit<
      SourceBoardRecord,
      "id" | "consecutiveFailures" | "lastJobCount"
    >,
  ): Promise<SourceBoardRecord> {
    const existing = [...this.boards.values()].find(
      (b) =>
        b.sourceId === board.sourceId &&
        b.boardIdentifier === board.boardIdentifier,
    );
    if (existing) return existing;

    const record: SourceBoardRecord = {
      ...board,
      id: randomUUID(),
      consecutiveFailures: 0,
      lastJobCount: 0,
    };
    this.boards.set(record.id, record);
    return record;
  }

  async updateBoard(
    boardId: string,
    patch: Partial<SourceBoardRecord>,
  ): Promise<void> {
    const existing = this.boards.get(boardId);
    if (existing) this.boards.set(boardId, { ...existing, ...patch });
  }

  /* -------------------------------- dedup ------------------------------- */

  async getDedupeCandidates(companySlugs: string[]): Promise<DedupeCandidate[]> {
    const wanted = new Set(companySlugs);
    return [...this.opportunities.values()]
      .filter((o) => wanted.size === 0 || wanted.has(o.companySlug))
      .map((o) => ({
        opportunityId: o.id,
        slug: o.slug,
        companySlug: o.companySlug,
        title: o.title,
        location: o.location,
        applicationUrl: o.applicationUrl,
        // The postings already behind this listing, for the dedupe
        // ladder's same-source rule.
        refs: [...this.sourceRefs.values()]
          .filter((r) => r.opportunityId === o.id)
          .map((r) => ({ sourceId: r.sourceId, externalId: r.externalId })),
      }));
  }

  async findBySourceExternalId(
    sourceId: string,
    externalId: string,
  ): Promise<string | null> {
    const ref = [...this.sourceRefs.values()].find(
      (r) => r.sourceId === sourceId && r.externalId === externalId,
    );
    return ref?.opportunityId ?? null;
  }

  /* -------------------------------- write ------------------------------- */

  async upsertJob(input: {
    job: NormalizedJob;
    sourceId: string;
    mergeInto?: string;
    now: string;
  }): Promise<UpsertResult> {
    const { job, sourceId, mergeInto, now } = input;

    const existing = mergeInto ? this.opportunities.get(mergeInto) : undefined;

    if (!existing) {
      const id = randomUUID();
      this.opportunities.set(id, {
        id,
        slug: job.slug,
        title: job.title,
        companyId: job.companySlug,
        companySlug: job.companySlug,
        companyName: job.companyName,
        type: job.type,
        location: job.location,
        applicationUrl: job.applicationUrl,
        lifecycle: "NEW",
        contentHash: job.contentHash,
        deadline: job.deadline,
        lastSeenAt: now,
        lastVerifiedAt: now,
        closedAt: null,
        reopenedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      this.writeSourceRef(id, job, sourceId, now, true);
      return { opportunityId: id, outcome: "created" };
    }

    // A listing that had gone away and is now back.
    const wasGone =
      existing.lifecycle === "CLOSED" || existing.lifecycle === "EXPIRED";
    const changed = existing.contentHash !== job.contentHash;

    // The first source to report a job owns its content; a second source
    // merging in contributes a reference, not a rewrite.
    const primaryRef = [...this.sourceRefs.values()].find(
      (r) => r.opportunityId === existing.id && r.isPrimary,
    );
    const isPrimaryWriter =
      !primaryRef ||
      (primaryRef.sourceId === sourceId &&
        primaryRef.externalId === job.externalId);

    const contentUpdate =
      changed && isPrimaryWriter
        ? {
            title: job.title,
            type: job.type,
            location: job.location,
            applicationUrl: job.applicationUrl,
            contentHash: job.contentHash,
          }
        : {};

    this.opportunities.set(existing.id, {
      ...existing,
      ...contentUpdate,
      lifecycle: wasGone ? "REOPENED" : "ACTIVE",
      deadline: job.deadline ?? existing.deadline,
      lastSeenAt: now,
      lastVerifiedAt: now,
      reopenedAt: wasGone ? now : existing.reopenedAt,
      closedAt: wasGone ? null : existing.closedAt,
      updatedAt: now,
    });

    this.writeSourceRef(existing.id, job, sourceId, now, false);

    if (wasGone) return { opportunityId: existing.id, outcome: "reopened" };
    return {
      opportunityId: existing.id,
      outcome: changed ? "updated" : "unchanged",
      mergedInto: mergeInto,
    };
  }

  private writeSourceRef(
    opportunityId: string,
    job: NormalizedJob,
    sourceId: string,
    now: string,
    isPrimary: boolean,
  ): void {
    const key = `${sourceId}::${job.externalId}`;
    const existing = this.sourceRefs.get(key);

    if (existing) {
      this.sourceRefs.set(key, {
        ...existing,
        lastSeenAt: now,
        lastVerifiedAt: now,
        disappearedAt: null,
      });
    } else {
      this.sourceRefs.set(key, {
        id: randomUUID(),
        opportunityId,
        sourceId,
        externalId: job.externalId,
        externalUrl: job.externalUrl,
        isPrimary,
        firstSeenAt: now,
        lastSeenAt: now,
        lastVerifiedAt: now,
        disappearedAt: null,
      });
    }

    // Raw payloads are kept keyed by source ref so normalisation can be
    // re-run without re-fetching.
    this.rawPayloads.set(key, job);
  }

  async countLiveRefs(sourceId: string): Promise<number> {
    let live = 0;
    for (const ref of this.sourceRefs.values()) {
      if (ref.sourceId === sourceId && !ref.disappearedAt) live++;
    }
    return live;
  }

  async countMissingRefs(
    sourceId: string,
    seenExternalIds: string[],
  ): Promise<number> {
    const seen = new Set(seenExternalIds);
    let missing = 0;
    for (const ref of this.sourceRefs.values()) {
      if (ref.sourceId !== sourceId) continue;
      if (ref.disappearedAt) continue;
      if (seen.has(ref.externalId)) continue;
      missing++;
    }
    return missing;
  }

  async closeMissing(input: {
    sourceId: string;
    seenExternalIds: string[];
    now: string;
  }): Promise<number> {
    const { sourceId, seenExternalIds, now } = input;
    const seen = new Set(seenExternalIds);
    let closed = 0;

    for (const [key, ref] of this.sourceRefs) {
      if (ref.sourceId !== sourceId) continue;
      if (seen.has(ref.externalId)) continue;
      if (ref.disappearedAt) continue;

      this.sourceRefs.set(key, { ...ref, disappearedAt: now });

      // The canonical listing only closes when every source has dropped it.
      const others = [...this.sourceRefs.values()].filter(
        (r) =>
          r.opportunityId === ref.opportunityId &&
          r.externalId !== ref.externalId &&
          !r.disappearedAt,
      );
      if (others.length > 0) continue;

      const opp = this.opportunities.get(ref.opportunityId);
      if (opp && opp.lifecycle !== "CLOSED") {
        this.opportunities.set(opp.id, {
          ...opp,
          lifecycle: "CLOSED",
          closedAt: now,
          updatedAt: now,
        });
        closed++;
      }
    }

    return closed;
  }

  async expirePastDeadline(now: string): Promise<number> {
    let expired = 0;
    const cutoff = Date.parse(now);

    for (const [id, opp] of this.opportunities) {
      if (!opp.deadline) continue;
      if (opp.lifecycle === "CLOSED" || opp.lifecycle === "EXPIRED") continue;
      const deadline = Date.parse(opp.deadline);
      if (Number.isNaN(deadline) || deadline >= cutoff) continue;

      this.opportunities.set(id, {
        ...opp,
        lifecycle: "EXPIRED",
        updatedAt: now,
      });
      expired++;
    }

    return expired;
  }

  /* --------------------------------- runs -------------------------------- */

  async startSyncRun(sourceId: string, now: string): Promise<SyncRunRecord> {
    const run: SyncRunRecord = {
      id: randomUUID(),
      sourceId,
      status: "RUNNING",
      startedAt: now,
      boardsAttempted: 0,
      boardsSucceeded: 0,
      itemsFetched: 0,
      itemsRejected: 0,
      itemsCreated: 0,
      itemsUpdated: 0,
      itemsUnchanged: 0,
      itemsClosed: 0,
      itemsReopened: 0,
      duplicatesMerged: 0,
      warnings: [],
    };
    this.runs.set(run.id, run);
    return run;
  }

  async finishSyncRun(
    runId: string,
    patch: Partial<SyncRunRecord> & { status: SyncStatus },
  ): Promise<void> {
    const existing = this.runs.get(runId);
    if (existing) this.runs.set(runId, { ...existing, ...patch });
  }

  async listSyncRuns(limit = 50): Promise<SyncRunRecord[]> {
    return [...this.runs.values()]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
  }

  async log(
    runId: string,
    level: "debug" | "info" | "warn" | "error",
    message: string,
    context?: Record<string, unknown>,
  ): Promise<void> {
    this.logs.push({
      runId,
      level,
      message,
      context,
      at: new Date().toISOString(),
    });
  }

  getLogs(runId?: string) {
    return runId ? this.logs.filter((l) => l.runId === runId) : this.logs;
  }

  /* ------------------------------ discovery ------------------------------ */

  async recordDiscoveredCompany(
    input: DiscoveredCompanyInput,
  ): Promise<{
    id: string;
    promotedAt: string | null;
    previousEvidence: unknown;
  }> {
    const existing = [...this.discovered.values()].find(
      (d) => d.careersUrl === input.careersUrl,
    );
    // Re-discovering a lead refreshes the one already on file, including
    // whether it has been promoted, so a second run does not create a
    // duplicate board for the same careers URL. The evidence it was last
    // judged on is handed back so the caller can see what changed.
    if (existing) {
      const previousEvidence = existing.evidence ?? null;
      this.discovered.set(existing.id, {
        ...existing,
        confidence: input.confidence,
        detectedAts: input.detectedAts,
        detectedBoardId: input.detectedBoardId,
        evidence: input.evidence,
      });
      return {
        id: existing.id,
        promotedAt: existing.promotedAt,
        previousEvidence,
      };
    }

    const id = randomUUID();
    this.discovered.set(id, { ...input, id, promotedAt: null });
    return { id, promotedAt: null, previousEvidence: null };
  }

  async listDiscoveredCompanies(limit = 100) {
    return [...this.discovered.values()].slice(0, limit);
  }

  async promoteDiscoveredCompany(
    id: string,
    options: { approvedBy?: string } = {},
  ): Promise<SourceBoardRecord | null> {
    const lead = this.discovered.get(id);
    if (!lead || !lead.detectedAts || !lead.detectedBoardId) return null;

    // Same guard as the Postgres store, so behaviour verified against
    // this store holds there too.
    const decision = promotionGuard(lead);
    if (decision.action !== "promote") {
      const overridable =
        decision.blocker === "grade" || decision.blocker === "evidence";
      if (!(overridable && options.approvedBy)) {
        throw new PromotionBlockedError(
          decision.blocker,
          `Refusing to promote "${lead.name}": ${decision.why}`,
        );
      }
    }

    const board = await this.addBoard({
      sourceId: lead.detectedAts,
      boardIdentifier: lead.detectedBoardId,
      companyName: lead.name,
      enabled: true,
    });

    this.discovered.set(id, { ...lead, promotedAt: new Date().toISOString() });
    return board;
  }

  /* -------------------------------- reads -------------------------------- */

  async countOpportunities() {
    const byLifecycle: Record<string, number> = {};
    const bySource: Record<string, number> = {};

    for (const opp of this.opportunities.values()) {
      byLifecycle[opp.lifecycle] = (byLifecycle[opp.lifecycle] ?? 0) + 1;
    }

    const refsByOpportunity = new Map<string, Set<string>>();
    for (const ref of this.sourceRefs.values()) {
      bySource[ref.sourceId] = (bySource[ref.sourceId] ?? 0) + 1;
      const set = refsByOpportunity.get(ref.opportunityId) ?? new Set();
      set.add(ref.sourceId);
      refsByOpportunity.set(ref.opportunityId, set);
    }

    const multiSource = [...refsByOpportunity.values()].filter(
      (s) => s.size > 1,
    ).length;

    return {
      total: this.opportunities.size,
      byLifecycle,
      bySource,
      multiSource,
    };
  }

  async listOpportunities(limit = 100): Promise<StoredOpportunity[]> {
    return [...this.opportunities.values()].slice(0, limit);
  }

  /* ------------------------------ test helpers --------------------------- */

  getSourceRefs(): StoredSourceRef[] {
    return [...this.sourceRefs.values()];
  }

  getRawPayload(sourceId: string, externalId: string): unknown {
    return this.rawPayloads.get(`${sourceId}::${externalId}`);
  }

  /**
   * The normalised job behind an opportunity, for the in-memory catalog.
   *
   * Additive read helper — no existing behaviour changes. The Postgres store
   * has these fields as real columns; in memory they live on the stored
   * payload, so the catalog needs a way back to them.
   */
  getNormalizedFor(opportunityId: string): NormalizedJob | undefined {
    for (const ref of this.sourceRefs.values()) {
      if (ref.opportunityId !== opportunityId) continue;
      const payload = this.rawPayloads.get(
        `${ref.sourceId}::${ref.externalId}`,
      );
      if (payload) return payload as NormalizedJob;
    }
    return undefined;
  }

  /** Source references for one opportunity. */
  getSourceRefsFor(opportunityId: string): StoredSourceRef[] {
    return [...this.sourceRefs.values()].filter(
      (r) => r.opportunityId === opportunityId,
    );
  }

  reset(): void {
    this.opportunities.clear();
    this.sourceRefs.clear();
    this.runs.clear();
    this.logs = [];
    this.rawPayloads.clear();
  }
}
