import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";

import { SOURCE_CATALOG } from "@/lib/sources/catalog";
import { getPrisma } from "@/server/db";
import {
  promotionGuard,
  PromotionBlockedError,
} from "@/server/discovery/leads";
import { companySlugFor, type DedupeCandidate } from "@/server/ingestion/dedupe";
import type { NormalizedJob } from "@/server/ingestion/normalize";
import type {
  DiscoveredCompanyInput,
  IngestionStore,
  SourceBoardRecord,
  SourceRecord,
  StoredOpportunity,
  SyncRunRecord,
  SyncStatus,
  UpsertResult,
} from "@/server/ingestion/store/types";

/**
 * Postgres implementation of the persistence port.
 *
 * Mirrors MemoryIngestionStore's semantics exactly — same dedup rules, same
 * lifecycle transitions — so behaviour verified against the memory store
 * holds here too.
 */
export class PrismaIngestionStore implements IngestionStore {
  private db: PrismaClient;

  constructor(client?: PrismaClient) {
    this.db = client ?? getPrisma();
  }

  /** Writes the catalog into the Source table. Safe to re-run. */
  async seedRegistry(): Promise<void> {
    for (const meta of SOURCE_CATALOG) {
      await this.db.source.upsert({
        where: { id: meta.id },
        create: {
          id: meta.id,
          label: meta.label,
          kind: meta.kind,
          enabled: meta.enabledByDefault,
          syncIntervalMinutes: meta.defaultSyncIntervalMinutes,
          minRequestIntervalMs: meta.minRequestIntervalMs,
          ...(meta.defaultMaxItemsPerRun !== undefined && {
            maxItemsPerRun: meta.defaultMaxItemsPerRun,
          }),
          accessRequirement: meta.accessRequirement,
          complianceNote: meta.complianceNote,
        },
        // Only metadata is refreshed; operator choices like `enabled` and
        // sync cadence are left alone.
        update: {
          label: meta.label,
          kind: meta.kind,
          accessRequirement: meta.accessRequirement,
          complianceNote: meta.complianceNote,
        },
      });
    }
  }

  /* ------------------------------ registry ------------------------------ */

  async listSources(): Promise<SourceRecord[]> {
    const rows = await this.db.source.findMany({ orderBy: { id: "asc" } });
    return rows.map(toSourceRecord);
  }

  async getSource(sourceId: string): Promise<SourceRecord | null> {
    const row = await this.db.source.findUnique({ where: { id: sourceId } });
    return row ? toSourceRecord(row) : null;
  }

  async upsertSource(record: SourceRecord): Promise<void> {
    await this.db.source.upsert({
      where: { id: record.id },
      create: {
        id: record.id,
        label: record.label,
        kind: record.kind as never,
        enabled: record.enabled,
        syncIntervalMinutes: record.syncIntervalMinutes,
        minRequestIntervalMs: record.minRequestIntervalMs,
        maxItemsPerRun: record.maxItemsPerRun,
        accessRequirement: record.accessRequirement ?? null,
        complianceNote: record.complianceNote ?? null,
      },
      update: {
        label: record.label,
        enabled: record.enabled,
        syncIntervalMinutes: record.syncIntervalMinutes,
        minRequestIntervalMs: record.minRequestIntervalMs,
        maxItemsPerRun: record.maxItemsPerRun,
      },
    });
  }

  async updateSourceHealth(
    sourceId: string,
    patch: Partial<SourceRecord>,
  ): Promise<void> {
    await this.db.source.update({
      where: { id: sourceId },
      data: {
        ...(patch.health !== undefined && { health: patch.health as never }),
        ...(patch.consecutiveFailures !== undefined && {
          consecutiveFailures: patch.consecutiveFailures,
        }),
        ...(patch.enabled !== undefined && { enabled: patch.enabled }),
        ...(patch.lastSyncStartedAt !== undefined && {
          lastSyncStartedAt: toDate(patch.lastSyncStartedAt),
        }),
        ...(patch.lastSuccessfulSyncAt !== undefined && {
          lastSuccessfulSyncAt: toDate(patch.lastSuccessfulSyncAt),
        }),
        ...(patch.lastFailureAt !== undefined && {
          lastFailureAt: toDate(patch.lastFailureAt),
        }),
        ...(patch.lastError !== undefined && { lastError: patch.lastError }),
      },
    });
  }

  async listBoards(sourceId: string): Promise<SourceBoardRecord[]> {
    const rows = await this.db.sourceBoard.findMany({
      where: { sourceId },
      include: { company: true },
    });

    return rows.map((row) => ({
      id: row.id,
      sourceId: row.sourceId,
      boardIdentifier: row.boardIdentifier,
      companyName: row.company?.name,
      enabled: row.enabled,
      consecutiveFailures: row.consecutiveFailures,
      lastError: row.lastError,
      lastSuccessfulSyncAt: row.lastSuccessfulSyncAt?.toISOString() ?? null,
      lastJobCount: row.lastJobCount,
    }));
  }

  async addBoard(
    board: Omit<
      SourceBoardRecord,
      "id" | "consecutiveFailures" | "lastJobCount"
    >,
  ): Promise<SourceBoardRecord> {
    const companyId = board.companyName
      ? (await this.ensureCompany(board.companyName)).id
      : undefined;

    const row = await this.db.sourceBoard.upsert({
      where: {
        sourceId_boardIdentifier: {
          sourceId: board.sourceId,
          boardIdentifier: board.boardIdentifier,
        },
      },
      create: {
        sourceId: board.sourceId,
        boardIdentifier: board.boardIdentifier,
        enabled: board.enabled,
        companyId,
      },
      update: { enabled: board.enabled, ...(companyId ? { companyId } : {}) },
    });

    return {
      id: row.id,
      sourceId: row.sourceId,
      boardIdentifier: row.boardIdentifier,
      companyName: board.companyName,
      enabled: row.enabled,
      consecutiveFailures: row.consecutiveFailures,
      lastError: row.lastError,
      lastSuccessfulSyncAt: row.lastSuccessfulSyncAt?.toISOString() ?? null,
      lastJobCount: row.lastJobCount,
    };
  }

  async updateBoard(
    boardId: string,
    patch: Partial<SourceBoardRecord>,
  ): Promise<void> {
    await this.db.sourceBoard.update({
      where: { id: boardId },
      data: {
        ...(patch.enabled !== undefined && { enabled: patch.enabled }),
        ...(patch.consecutiveFailures !== undefined && {
          consecutiveFailures: patch.consecutiveFailures,
        }),
        ...(patch.lastError !== undefined && { lastError: patch.lastError }),
        ...(patch.lastJobCount !== undefined && {
          lastJobCount: patch.lastJobCount,
        }),
        ...(patch.lastSuccessfulSyncAt !== undefined && {
          lastSuccessfulSyncAt: toDate(patch.lastSuccessfulSyncAt),
        }),
      },
    });
  }

  /* -------------------------------- dedup ------------------------------- */

  async getDedupeCandidates(
    companySlugs: string[],
  ): Promise<DedupeCandidate[]> {
    const rows = await this.db.opportunity.findMany({
      where:
        companySlugs.length > 0
          ? { company: { slug: { in: companySlugs } } }
          : undefined,
      select: {
        id: true,
        slug: true,
        title: true,
        location: true,
        applicationUrl: true,
        company: { select: { slug: true } },
        // Which postings already stand behind this listing. The dedupe
        // ladder needs them to tell one publisher's two same-named jobs
        // from two publishers carrying one job.
        sources: { select: { sourceId: true, externalId: true } },
      },
      // Bound the working set; dedup is scoped by company anyway.
      take: 5000,
    });

    return rows.map((row) => ({
      opportunityId: row.id,
      slug: row.slug,
      companySlug: row.company.slug,
      title: row.title,
      location: row.location,
      applicationUrl: row.applicationUrl,
      refs: row.sources,
    }));
  }

  async findBySourceExternalId(
    sourceId: string,
    externalId: string,
  ): Promise<string | null> {
    const row = await this.db.opportunitySource.findUnique({
      where: { sourceId_externalId: { sourceId, externalId } },
      select: { opportunityId: true },
    });
    return row?.opportunityId ?? null;
  }

  /* -------------------------------- write ------------------------------- */

  private async ensureCompany(name: string, slug?: string) {
    const companySlug = slug ?? slugifyCompany(name);
    return this.db.company.upsert({
      where: { slug: companySlug },
      create: { slug: companySlug, name, mark: markFor(name) },
      update: {},
    });
  }

  async upsertJob(input: {
    job: NormalizedJob;
    sourceId: string;
    mergeInto?: string;
    now: string;
  }): Promise<UpsertResult> {
    const { job, sourceId, mergeInto, now } = input;
    const at = new Date(now);

    const company = await this.ensureCompany(job.companyName, job.companySlug);

    const existing = mergeInto
      ? await this.db.opportunity.findUnique({ where: { id: mergeInto } })
      : null;

    if (!existing) {
      const created = await this.db.opportunity.create({
        data: {
          slug: await this.uniqueSlug(job.slug),
          title: job.title,
          companyId: company.id,
          type: job.type as never,
          roleCategory: job.roleCategory as never,
          location: job.location,
          city: job.city,
          country: job.country,
          mode: job.mode as never,
          salaryMin: job.salaryMin,
          salaryMax: job.salaryMax,
          salaryCurrency: job.salaryCurrency,
          salaryPeriod: job.salaryPeriod,
          salaryRaw: job.salaryRaw,
          skills: job.skills,
          deadline: toDate(job.deadline),
          postedAt: toDate(job.postedAt),
          experienceLevel: job.experienceLevel as never,
          gradBatches: job.gradBatches,
          degrees: job.degrees,
          branches: job.branches,
          descriptionHtml: job.descriptionHtml,
          descriptionText: job.descriptionText,
          applicationUrl: job.applicationUrl,
          lifecycle: "NEW",
          contentHash: job.contentHash,
          lastSeenAt: at,
          lastVerifiedAt: at,
        },
      });

      await this.writeSourceRef(created.id, job, sourceId, at, true);
      return { opportunityId: created.id, outcome: "created" };
    }

    /*
     * An administrator's listing is never rewritten by a source.
     *
     * Deduplication can match an ingested posting to a row a person
     * created and curated here. Without this, the next sync would replace
     * their title, description and deadline with the board's version, and
     * flip the lifecycle they chose — their edits would silently disappear
     * on a schedule, which is the worst kind of data loss because nobody
     * is at a keyboard when it happens.
     *
     * The source reference is still written, and `lastSeenAt` still moves,
     * so we keep knowing the posting is live out there — and because a
     * reference now exists, `closeMissing` must also leave these rows
     * alone. It does; see the guard there.
     */
    if (existing.adminManaged) {
      await this.db.opportunity.update({
        where: { id: existing.id },
        data: { lastSeenAt: at, lastVerifiedAt: at },
      });
      await this.writeSourceRef(existing.id, job, sourceId, at, false);
      return { opportunityId: existing.id, outcome: "unchanged" };
    }

    const wasGone =
      existing.lifecycle === "CLOSED" || existing.lifecycle === "EXPIRED";
    const changed = existing.contentHash !== job.contentHash;

    /*
     * Whether this source may rewrite the canonical content.
     *
     * The first source to report a job owns its fields. A second source
     * merging in contributes a reference and its raw payload, but must not
     * overwrite a description the primary source published — otherwise the
     * canonical row would flip-flop depending on sync order.
     */
    const primaryRef = await this.db.opportunitySource.findFirst({
      where: { opportunityId: existing.id, isPrimary: true },
      select: { sourceId: true, externalId: true },
    });

    const isPrimaryWriter =
      !primaryRef ||
      (primaryRef.sourceId === sourceId &&
        primaryRef.externalId === job.externalId);

    /*
     * Detecting a content change is useless without persisting it. Without
     * this block the hash updated but the columns did not, so a listing's
     * description stayed frozen at whatever it said on first ingest.
     */
    const contentUpdate =
      changed && isPrimaryWriter
        ? {
            title: job.title,
            type: job.type as never,
            roleCategory: job.roleCategory as never,
            location: job.location,
            city: job.city,
            country: job.country,
            mode: job.mode as never,
            salaryMin: job.salaryMin,
            salaryMax: job.salaryMax,
            salaryCurrency: job.salaryCurrency,
            salaryPeriod: job.salaryPeriod,
            salaryRaw: job.salaryRaw,
            skills: job.skills,
            postedAt: toDate(job.postedAt),
            experienceLevel: job.experienceLevel as never,
            gradBatches: job.gradBatches,
            degrees: job.degrees,
            branches: job.branches,
            applicationUrl: job.applicationUrl,
            contentHash: job.contentHash,
            /**
             * A description is only ever replaced by another description.
             *
             * Detail fetches are capped per run, so a listing beyond the
             * cap comes back from the list endpoint with no description at
             * all. Writing that straight through replaced text we had
             * already fetched with null, and the catalog quietly lost
             * descriptions it once had — found by extraction re-selecting
             * listings whose stored hash was of real text while the column
             * had become empty.
             *
             * This is the same rule the deadline below already follows: a
             * source that happens not to publish a field on this pass has
             * not told us the field is gone.
             */
            ...(job.descriptionText?.trim()
              ? { descriptionText: job.descriptionText }
              : {}),
            ...(job.descriptionHtml?.trim()
              ? { descriptionHtml: job.descriptionHtml }
              : {}),
          }
        : {};

    await this.db.opportunity.update({
      where: { id: existing.id },
      data: {
        lifecycle: wasGone ? "REOPENED" : "ACTIVE",
        lastSeenAt: at,
        lastVerifiedAt: at,
        ...(wasGone ? { reopenedAt: at, closedAt: null } : {}),
        ...contentUpdate,
        // A deadline is only ever added, never cleared by a source that
        // happens not to publish one.
        ...(job.deadline ? { deadline: new Date(job.deadline) } : {}),
      },
    });

    await this.writeSourceRef(existing.id, job, sourceId, at, false);

    if (wasGone) return { opportunityId: existing.id, outcome: "reopened" };
    return {
      opportunityId: existing.id,
      outcome: changed ? "updated" : "unchanged",
      mergedInto: mergeInto,
    };
  }

  /** Slugs are unique; collisions get a numeric suffix. */
  private async uniqueSlug(base: string): Promise<string> {
    const existing = await this.db.opportunity.findUnique({
      where: { slug: base },
      select: { id: true },
    });
    if (!existing) return base;

    for (let i = 2; i < 100; i++) {
      const candidate = `${base}-${i}`.slice(0, 190);
      const clash = await this.db.opportunity.findUnique({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!clash) return candidate;
    }
    return `${base}-${Date.now()}`.slice(0, 190);
  }

  private async writeSourceRef(
    opportunityId: string,
    job: NormalizedJob,
    sourceId: string,
    at: Date,
    isPrimary: boolean,
  ): Promise<void> {
    await this.db.opportunitySource.upsert({
      where: {
        sourceId_externalId: { sourceId, externalId: job.externalId },
      },
      create: {
        opportunityId,
        sourceId,
        externalId: job.externalId,
        externalUrl: job.externalUrl,
        rawPayload: job as unknown as Prisma.InputJsonValue,
        isPrimary,
        firstSeenAt: at,
        lastSeenAt: at,
        lastVerifiedAt: at,
      },
      update: {
        lastSeenAt: at,
        lastVerifiedAt: at,
        disappearedAt: null,
        externalUrl: job.externalUrl,
        rawPayload: job as unknown as Prisma.InputJsonValue,
      },
    });
  }

  async countLiveRefs(sourceId: string): Promise<number> {
    return this.db.opportunitySource.count({
      where: { sourceId, disappearedAt: null },
    });
  }

  async countMissingRefs(
    sourceId: string,
    seenExternalIds: string[],
  ): Promise<number> {
    return this.db.opportunitySource.count({
      where: {
        sourceId,
        disappearedAt: null,
        externalId: { notIn: seenExternalIds },
      },
    });
  }

  async closeMissing(input: {
    sourceId: string;
    seenExternalIds: string[];
    now: string;
  }): Promise<number> {
    const { sourceId, seenExternalIds, now } = input;
    const at = new Date(now);

    const stale = await this.db.opportunitySource.findMany({
      where: {
        sourceId,
        disappearedAt: null,
        externalId: { notIn: seenExternalIds },
      },
      select: { id: true, opportunityId: true },
    });

    if (stale.length === 0) return 0;

    /*
     * The decision about *whether* a closure this large is plausible lives
     * in the pipeline, not here — see the mass-closure guard around its
     * `closeMissing` call. Keeping it there rather than in each store
     * means the rule is written once and applies to every store, instead
     * of being a property of the database the test suite does not use.
     */

    await this.db.opportunitySource.updateMany({
      where: { id: { in: stale.map((s) => s.id) } },
      data: { disappearedAt: at },
    });

    let closed = 0;

    for (const ref of stale) {
      // Only close the canonical listing once every source has dropped it.
      const alive = await this.db.opportunitySource.count({
        where: { opportunityId: ref.opportunityId, disappearedAt: null },
      });
      if (alive > 0) continue;

      const result = await this.db.opportunity.updateMany({
        where: {
          id: ref.opportunityId,
          lifecycle: { not: "CLOSED" },
          // An administrator closes their own listings. A source dropping
          // a posting it once matched is not permission to retire one.
          adminManaged: false,
        },
        data: { lifecycle: "CLOSED", closedAt: at },
      });
      closed += result.count;
    }

    return closed;
  }

  /**
   * Admin listings are included here, deliberately.
   *
   * Unlike closing, expiry is not a source's opinion — it is the deadline
   * the administrator typed themselves arriving. Exempting their rows
   * would leave visibly dead listings in the catalogue with a date in the
   * past printed on them, which readers notice faster than we would.
   */
  async expirePastDeadline(now: string): Promise<number> {
    const result = await this.db.opportunity.updateMany({
      where: {
        deadline: { not: null, lt: new Date(now) },
        lifecycle: { notIn: ["CLOSED", "EXPIRED"] },
      },
      data: { lifecycle: "EXPIRED" },
    });
    return result.count;
  }

  /* --------------------------------- runs -------------------------------- */

  /**
   * How long a run may sit in RUNNING before it is presumed dead.
   *
   * Was one hour, on the reasoning that a 650-posting board fetching a
   * description per posting takes about twenty minutes. Hacker News broke
   * that assumption: its "Who is hiring" thread is one board of ~900
   * comments, and a complete run takes **76 minutes** measured. So every
   * hnhiring run was reaped at sixty minutes and recorded as "the process
   * stopped before reporting a result" — the source had listings in the
   * catalogue and had never once been marked successful, which read as a
   * crash and was really a stopwatch.
   *
   * Three hours now: comfortably above the slowest real run, still short
   * enough that a genuinely dead run does not hide a source's last
   * success for a day.
   */
  private static readonly ABANDONED_RUN_MS = Number(
    process.env.INGESTION_ABANDONED_RUN_MS ?? 3 * 60 * 60 * 1000,
  );

  /**
   * The same reaping as `startSyncRun`, but for every source at once.
   *
   * Called at worker boot and on a timer, so a source that crashed and was
   * then disabled — or simply has a long interval — does not keep a
   * permanently RUNNING row that hides its real last-success time.
   */
  async reapAbandonedRuns(now: string): Promise<number> {
    const cutoff = new Date(
      Date.parse(now) - PrismaIngestionStore.ABANDONED_RUN_MS,
    );

    const { count } = await this.db.syncRun.updateMany({
      where: { status: "RUNNING", startedAt: { lt: cutoff } },
      data: {
        status: "FAILED",
        finishedAt: new Date(now),
        error:
          "Run did not finish — the process stopped before reporting a result. Marked failed by the stale-run sweep.",
      },
    });

    return count;
  }

  async startSyncRun(sourceId: string, now: string): Promise<SyncRunRecord> {
    /**
     * Close out runs that died without finishing.
     *
     * A process killed mid-sync — a crashed worker, a lost database
     * connection, an operator stopping a container — leaves its row in
     * RUNNING forever. Six such rows had accumulated here, and each one
     * makes "when did this source last sync?" unanswerable: the newest row
     * for the source is a run that never ended.
     *
     * They are marked FAILED rather than deleted. The run genuinely did
     * fail, and the history is worth keeping.
     */
    const cutoff = new Date(
      Date.parse(now) - PrismaIngestionStore.ABANDONED_RUN_MS,
    );

    await this.db.syncRun.updateMany({
      where: { sourceId, status: "RUNNING", startedAt: { lt: cutoff } },
      data: {
        status: "FAILED",
        finishedAt: new Date(now),
        error:
          "Run did not finish — the process stopped before reporting a result. Marked failed when a later run started.",
      },
    });

    const row = await this.db.syncRun.create({
      data: { sourceId, status: "RUNNING", startedAt: new Date(now) },
    });
    return toSyncRun(row);
  }

  async finishSyncRun(
    runId: string,
    patch: Partial<SyncRunRecord> & { status: SyncStatus },
  ): Promise<void> {
    await this.db.syncRun.update({
      where: { id: runId },
      data: {
        status: patch.status as never,
        finishedAt: toDate(patch.finishedAt) ?? new Date(),
        durationMs: patch.durationMs ?? null,
        boardsAttempted: patch.boardsAttempted ?? 0,
        boardsSucceeded: patch.boardsSucceeded ?? 0,
        itemsFetched: patch.itemsFetched ?? 0,
        itemsRejected: patch.itemsRejected ?? 0,
        itemsCreated: patch.itemsCreated ?? 0,
        itemsUpdated: patch.itemsUpdated ?? 0,
        itemsUnchanged: patch.itemsUnchanged ?? 0,
        itemsClosed: patch.itemsClosed ?? 0,
        itemsReopened: patch.itemsReopened ?? 0,
        duplicatesMerged: patch.duplicatesMerged ?? 0,
        warnings: patch.warnings ?? [],
        error: patch.error ?? null,
      },
    });
  }

  async listSyncRuns(limit = 50): Promise<SyncRunRecord[]> {
    const rows = await this.db.syncRun.findMany({
      orderBy: { startedAt: "desc" },
      take: limit,
    });
    return rows.map(toSyncRun);
  }

  /**
   * Writes one line to the run log.
   *
   * Failures here are swallowed on purpose. Logging is how the pipeline
   * describes its work; it must never be able to end that work. The
   * writes it guards are already retried and idempotent on
   * (source, external id), so losing a log line costs a line — whereas
   * letting this throw costs the run.
   *
   * That is not hypothetical. A sync of every registered source got five
   * sources in, hit a dropped Supabase pooler connection while recording
   * a *warning*, and aborted: greenhouse's 56 boards and every source
   * after it alphabetically never ran, and the one visible symptom was a
   * stack trace pointing at `syncLogEntry.create`. The listing writes
   * themselves had survived the same drop by retrying.
   *
   * The failure still surfaces on stderr, so a database that has gone
   * away entirely is not silent — it is just not fatal.
   */
  async log(
    runId: string,
    level: string,
    message: string,
    context?: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.db.syncLogEntry.create({
        data: {
          syncRunId: runId,
          level,
          message,
          context: (context ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (error) {
      console.warn(
        `[ingestion] run ${runId}: log line dropped (${level}: ${message}) — ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /* ------------------------------ discovery ------------------------------ */

  async recordDiscoveredCompany(
    input: DiscoveredCompanyInput,
  ): Promise<{
    id: string;
    promotedAt: string | null;
    previousEvidence: unknown;
  }> {
    /*
     * Read before writing, because an upsert returns the row as it is
     * afterwards and the caller needs to know what it was before.
     */
    const prior = await this.db.discoveredCompany.findUnique({
      where: { careersUrl: input.careersUrl },
      select: { evidence: true },
    });

    const row = await this.db.discoveredCompany.upsert({
      select: { id: true, promotedAt: true },
      where: { careersUrl: input.careersUrl },
      create: {
        name: input.name,
        domain: input.domain,
        careersUrl: input.careersUrl,
        detectedAts: input.detectedAts,
        detectedBoardId: input.detectedBoardId,
        confidence: input.confidence,
        discoveredVia: input.discoveredVia,
        evidence: (input.evidence ?? undefined) as
          | Prisma.InputJsonValue
          | undefined,
      },
      update: {
        confidence: input.confidence,
        detectedAts: input.detectedAts,
        detectedBoardId: input.detectedBoardId,
        /*
         * Evidence is refreshed, not left as first filed. It carries the
         * match grade, the authorization status and the live posting
         * count — the three things promotion is decided on — so stale
         * evidence would mean deciding on a stale observation.
         */
        evidence: (input.evidence ?? undefined) as
          | Prisma.InputJsonValue
          | undefined,
      },
    });

    return {
      id: row.id,
      promotedAt: row.promotedAt?.toISOString() ?? null,
      previousEvidence: prior?.evidence ?? null,
    };
  }

  async listDiscoveredCompanies(limit = 100) {
    const rows = await this.db.discoveredCompany.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      domain: row.domain ?? undefined,
      careersUrl: row.careersUrl,
      detectedAts: row.detectedAts ?? undefined,
      detectedBoardId: row.detectedBoardId ?? undefined,
      confidence: row.confidence,
      discoveredVia: row.discoveredVia,
      evidence: row.evidence,
      promotedAt: row.promotedAt?.toISOString() ?? null,
    }));
  }

  async promoteDiscoveredCompany(
    id: string,
    options: { approvedBy?: string } = {},
  ): Promise<SourceBoardRecord | null> {
    const lead = await this.db.discoveredCompany.findUnique({ where: { id } });
    if (!lead?.detectedAts || !lead.detectedBoardId) return null;

    /*
     * The guard sits here rather than in the caller because this method
     * is what actually registers a board. A check in the discovery script
     * would be a check one new caller could forget.
     */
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

    await this.db.discoveredCompany.update({
      where: { id },
      data: {
        promotedAt: new Date(),
        // A human override is part of the lead's provenance, so it is
        // written down next to the evidence it overrode.
        ...(options.approvedBy
          ? {
              evidence: {
                ...(typeof lead.evidence === "object" && lead.evidence
                  ? (lead.evidence as Record<string, unknown>)
                  : {}),
                approvedBy: options.approvedBy,
                approvedAt: new Date().toISOString(),
              } as Prisma.InputJsonValue,
            }
          : {}),
      },
    });

    return board;
  }

  /* -------------------------------- reads -------------------------------- */

  async countOpportunities() {
    const [total, byLifecycleRows, bySourceRows] = await Promise.all([
      this.db.opportunity.count(),
      this.db.opportunity.groupBy({ by: ["lifecycle"], _count: true }),
      this.db.opportunitySource.groupBy({ by: ["sourceId"], _count: true }),
    ]);

    const byLifecycle: Record<string, number> = {};
    for (const row of byLifecycleRows) {
      byLifecycle[row.lifecycle] = row._count as unknown as number;
    }

    const bySource: Record<string, number> = {};
    for (const row of bySourceRows) {
      bySource[row.sourceId] = row._count as unknown as number;
    }

    const multiSourceRows = await this.db.opportunitySource.groupBy({
      by: ["opportunityId"],
      _count: { sourceId: true },
      having: { sourceId: { _count: { gt: 1 } } },
    });

    return {
      total,
      byLifecycle,
      bySource,
      multiSource: multiSourceRows.length,
    };
  }

  async listOpportunities(limit = 100): Promise<StoredOpportunity[]> {
    const rows = await this.db.opportunity.findMany({
      orderBy: { lastSeenAt: "desc" },
      take: limit,
      include: { company: true },
    });

    return rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      companyId: row.companyId,
      companySlug: row.company.slug,
      companyName: row.company.name,
      type: row.type,
      location: row.location,
      applicationUrl: row.applicationUrl,
      lifecycle: row.lifecycle as StoredOpportunity["lifecycle"],
      contentHash: row.contentHash,
      deadline: row.deadline?.toISOString() ?? null,
      lastSeenAt: row.lastSeenAt.toISOString(),
      lastVerifiedAt: row.lastVerifiedAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
      reopenedAt: row.reopenedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }
}

/* ------------------------------- helpers -------------------------------- */

function toDate(value?: string | null): Date | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/**
 * A company's slug — the *same* one ingestion uses.
 *
 * There were two of these. Registering a board went through a plain
 * slugify, while ingesting a listing went through `companySlugFor`,
 * which strips legal suffixes. For any employer whose name carries one —
 * Technologies, Labs, Private, Limited, Group — the two disagreed and
 * the database grew two Company rows for one employer: the board linked
 * to one, every listing to the other, and nothing joined them.
 *
 * HCL Technologies is where it surfaced: `hcl-technologies` with one
 * board and no listings, beside `hcl` with fifteen listings and no board.
 * Delegating settles it, and leaves exactly one definition of what makes
 * two spellings the same company.
 */
function slugifyCompany(name: string): string {
  return companySlugFor(name) || "unknown";
}

function markFor(name: string): string {
  const words = name.replace(/[^A-Za-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length === 0) return "??";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function toSourceRecord(row: {
  id: string;
  label: string;
  kind: string;
  enabled: boolean;
  syncIntervalMinutes: number;
  minRequestIntervalMs: number;
  maxItemsPerRun: number;
  health: string;
  consecutiveFailures: number;
  lastSyncStartedAt: Date | null;
  lastSuccessfulSyncAt: Date | null;
  lastFailureAt: Date | null;
  lastError: string | null;
  accessRequirement: string | null;
  complianceNote: string | null;
}): SourceRecord {
  return {
    id: row.id,
    label: row.label,
    kind: row.kind,
    enabled: row.enabled,
    syncIntervalMinutes: row.syncIntervalMinutes,
    minRequestIntervalMs: row.minRequestIntervalMs,
    maxItemsPerRun: row.maxItemsPerRun,
    health: row.health as SourceRecord["health"],
    consecutiveFailures: row.consecutiveFailures,
    lastSyncStartedAt: row.lastSyncStartedAt?.toISOString() ?? null,
    lastSuccessfulSyncAt: row.lastSuccessfulSyncAt?.toISOString() ?? null,
    lastFailureAt: row.lastFailureAt?.toISOString() ?? null,
    lastError: row.lastError,
    accessRequirement: row.accessRequirement,
    complianceNote: row.complianceNote,
  };
}

function toSyncRun(row: {
  id: string;
  sourceId: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: number | null;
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
  error: string | null;
}): SyncRunRecord {
  return {
    id: row.id,
    sourceId: row.sourceId,
    status: row.status as SyncStatus,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    durationMs: row.durationMs,
    boardsAttempted: row.boardsAttempted,
    boardsSucceeded: row.boardsSucceeded,
    itemsFetched: row.itemsFetched,
    itemsRejected: row.itemsRejected,
    itemsCreated: row.itemsCreated,
    itemsUpdated: row.itemsUpdated,
    itemsUnchanged: row.itemsUnchanged,
    itemsClosed: row.itemsClosed,
    itemsReopened: row.itemsReopened,
    duplicatesMerged: row.duplicatesMerged,
    warnings: row.warnings,
    error: row.error,
  };
}
