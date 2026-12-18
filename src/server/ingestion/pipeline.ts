import { buildIndex, findDuplicate, indexJob } from "@/server/ingestion/dedupe";
import { createHttpClient } from "@/server/ingestion/http";
import { normalizeBatch, type NormalizedJob } from "@/server/ingestion/normalize";
import { requireConnector } from "@/server/ingestion/registry";
import type { IngestionStore, SyncRunRecord, SyncStatus } from "@/server/ingestion/store/types";
import {
  BoardNotFoundError,
  ConnectorNotImplementedError,
  type ConnectorLogger,
} from "@/server/ingestion/types";

/**
 * Runs one source end to end:
 *
 *   boards → fetch → normalise → validate → dedupe → upsert → lifecycle
 *
 * Failure policy: a single board failing degrades the run to PARTIAL rather
 * than failing it, because one dead board should not stop the other forty.
 * A run only FAILs when every board failed, or the connector itself is
 * unusable.
 *
 * Crucially, `closeMissing` only runs when at least one board succeeded.
 * Otherwise a transient network outage would look like "every job vanished"
 * and close the entire catalog.
 */

export interface SyncOptions {
  sourceId: string;
  store: IngestionStore;
  /** Restrict the run to specific boards. */
  boardIdentifiers?: string[];
  /** Override the per-board item cap. */
  limitPerBoard?: number;
  /** Injected in tests. */
  now?: () => string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onLog?: (level: string, message: string, context?: unknown) => void;
}

export interface SyncResult {
  runId: string;
  sourceId: string;
  status: SyncStatus;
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
  error?: string;
  durationMs: number;
}

const HEALTH_DEGRADED_AFTER = 1;
const HEALTH_FAILING_AFTER = 3;

/**
 * Retries for a single listing write, and the base delay between them.
 *
 * Doubling from 500ms gives roughly 0.5s, 1s, 2s, 4s — about eight seconds
 * of patience per row, which covers a pooler recycling a connection without
 * holding a run open through a real outage.
 */
const PERSIST_RETRIES = 4;
const PERSIST_BACKOFF_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runSync(options: SyncOptions): Promise<SyncResult> {
  const {
    sourceId,
    store,
    boardIdentifiers,
    limitPerBoard,
    now = () => new Date().toISOString(),
    fetchImpl,
    signal,
    onLog,
  } = options;

  const startedAt = now();
  const startMs = Date.now();

  const connector = requireConnector(sourceId);
  const sourceRecord = await store.getSource(sourceId);
  const run = await store.startSyncRun(sourceId, startedAt);

  const warnings: string[] = [];
  /** External ids that could not be written even after retrying. */
  const failedWrites: string[] = [];
  const logger = makeLogger(store, run.id, onLog);

  const totals = {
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
  };

  await store.updateSourceHealth(sourceId, { lastSyncStartedAt: startedAt });

  // A placeholder connector fails immediately and loudly.
  if (connector.meta.kind === "PLACEHOLDER") {
    const message =
      connector.meta.accessRequirement ?? "Connector not implemented.";
    await logger.error("Source is not implemented", { sourceId });
    return finish({
      status: "FAILED",
      error: `${sourceId} has no working connector: ${message}`,
    });
  }

  /*
   * Let the connector restore anything it needs that is not in its code,
   * before a single board is read. Only the careers connector uses this,
   * to rebuild employer access approvals from the leads that justified
   * them. A failure here fails the run rather than producing a source
   * whose every board is quietly denied.
   */
  if (connector.prepare) {
    try {
      await connector.prepare(store);
    } catch (error) {
      const message = describeError(error);
      await logger.error("Connector preparation failed", { sourceId, error: message });
      return finish({
        status: "FAILED",
        error: `${sourceId} could not be prepared: ${message}`,
      });
    }
  }

  const enabledBoards = (await store.listBoards(sourceId)).filter(
    (b) => b.enabled,
  );

  const boards = boardIdentifiers
    ? enabledBoards.filter((b) =>
        boardIdentifiers.includes(b.boardIdentifier),
      )
    : enabledBoards;

  /**
   * Whether this run looked at every enabled board for the source.
   *
   * `closeMissing` is scoped to the source, not the board, so a partial run
   * would mark every *unvisited* board's jobs as disappeared. Syncing one
   * Greenhouse board would close every other Greenhouse board's listings.
   */
  const isFullSourceSync = boards.length === enabledBoards.length;

  if (boards.length === 0) {
    // Not a success. A source with nothing registered has fetched nothing,
    // and reporting SUCCESS here marked it HEALTHY with a fresh
    // lastSuccessfulSyncAt — which is how five unconfigured sources sat
    // looking fine while the catalog was single-company.
    await logger.warn("No enabled boards registered for source", { sourceId });
    warnings.push(
      "No enabled boards are registered for this source, so nothing was fetched. Register a board before expecting listings.",
    );
    return finish({ status: "UNCONFIGURED" });
  }

  /*
   * Portals apply for everything through one page, so the URL step of
   * deduplication has to stand down for them. See
   * `SourceMeta.selfIdentifying`: without this, the National
   * Scholarship Portal's twenty-six distinct government schemes all
   * matched each other on the apply page they share and collapsed into a
   * single listing — one scholarship where there should have been 26.
   */
  const dedupeOptions = {
    selfIdentifying: connector.meta.selfIdentifying === true,
    /*
     * Lets the title steps distinguish "another publisher carrying this
     * job" from "this publisher's other job of the same name". Without
     * it, HCL Technologies' four separate "Hunter" requisitions became
     * one listing on the first careers crawl.
     */
    sourceId,
  };

  const http = createHttpClient({
    minIntervalMs:
      sourceRecord?.minRequestIntervalMs ?? connector.meta.minRequestIntervalMs,
    fetchImpl,
    onRetry: ({ url, attempt, delayMs, reason }) => {
      void logger.warn("Retrying request", { url, attempt, delayMs, reason });
    },
  });

  /*
   * The source's configured cap is a ceiling, not a default.
   *
   * It used to be only a fallback — `limitPerBoard ?? maxItemsPerRun` —
   * which meant anything that supplied its own number got it, whatever
   * the source was configured to allow. A queue job carries that number
   * in its payload, so a job enqueued before an operator lowered the cap
   * still ran at the old one when it was eventually picked up, and so did
   * a retry of it after a worker restart. That is not a hypothetical: a
   * careers board configured down to 15 pages was read 120 pages deep by
   * a job that had been sitting in Redis since before the change.
   *
   * Clamping here rather than at the call sites is deliberate — this is
   * the one place every invocation passes through, so a new caller cannot
   * forget to do it.
   */
  const configuredCeiling = sourceRecord?.maxItemsPerRun ?? 2000;
  const requestedLimit = limitPerBoard ?? configuredCeiling;
  const perBoardLimit = Math.min(requestedLimit, configuredCeiling);

  if (requestedLimit > configuredCeiling) {
    warnings.push(
      `Requested ${requestedLimit} item(s) per board but ${sourceId} is configured for ${configuredCeiling}; the configured cap applied.`,
    );
    await logger.warn("Clamped a per-board limit to the configured cap", {
      sourceId,
      requested: requestedLimit,
      applied: perBoardLimit,
    });
  }

  /*
   * The size of this source's catalogue before the run touches it.
   *
   * Read here rather than at closing time: by then the run has created a
   * reference for every listing it fetched, and counting those as part of
   * the "before" picture halves every ratio computed from it.
   */
  const liveBefore = await store.countLiveRefs(sourceId);

  const seenExternalIds: string[] = [];
  const allNormalized: NormalizedJob[] = [];

  for (const board of boards) {
    if (signal?.aborted) break;
    totals.boardsAttempted++;

    try {
      const result = await connector.fetchJobs({
        board: {
          boardIdentifier: board.boardIdentifier,
          companyName: board.companyName,
        },
        http,
        logger,
        limit: perBoardLimit,
        signal,
      });

      warnings.push(...result.warnings);
      totals.itemsFetched += result.jobs.length;

      const { jobs, rejected } = normalizeBatch(result.jobs, {
        defaultType: connector.meta.defaultOpportunityType,
      });
      totals.itemsRejected += rejected.length;

      for (const r of rejected) {
        warnings.push(
          `Rejected ${board.boardIdentifier}/${r.externalId}: ${r.reason}`,
        );
      }

      // Record what this source actually reported, for lifecycle below.
      for (const job of result.jobs) seenExternalIds.push(job.externalId);
      allNormalized.push(...jobs);

      totals.boardsSucceeded++;
      await store.updateBoard(board.id, {
        lastSuccessfulSyncAt: now(),
        lastJobCount: jobs.length,
        consecutiveFailures: 0,
        lastError: null,
      });
    } catch (error) {
      const message = describeError(error);

      // A board that no longer exists is a configuration problem, not a
      // transient failure — disable it rather than retrying it forever.
      if (error instanceof BoardNotFoundError) {
        await store.updateBoard(board.id, {
          enabled: false,
          lastError: `Board not found; disabled. ${message}`,
          consecutiveFailures: board.consecutiveFailures + 1,
        });
        warnings.push(
          `Board ${board.boardIdentifier} no longer exists and was disabled`,
        );
      } else {
        await store.updateBoard(board.id, {
          lastError: message,
          consecutiveFailures: board.consecutiveFailures + 1,
        });
        warnings.push(`Board ${board.boardIdentifier} failed: ${message}`);
      }

      await logger.error("Board fetch failed", {
        board: board.boardIdentifier,
        error: message,
      });

      if (error instanceof ConnectorNotImplementedError) {
        return finish({ status: "FAILED", error: message });
      }
    }
  }

  /* ----------------------------- persist ------------------------------- */

  if (allNormalized.length > 0) {
    const companySlugs = [...new Set(allNormalized.map((j) => j.companySlug))];
    const candidates = await store.getDedupeCandidates(companySlugs);
    const index = buildIndex(candidates);

    for (const job of allNormalized) {
      /**
       * Persist one listing, surviving a dropped database connection.
       *
       * Fetching runs to completion before any of it is written, so a
       * connection that dies here throws away every HTTP call the run
       * made — twenty minutes of them, on a large board. That is exactly
       * how the first SmartRecruiters backfill failed: `DatabaseNotReachable`
       * on the write, after all 656 descriptions had been fetched.
       *
       * Each write is independently committed and idempotent on
       * (sourceId, externalId), so retrying one is safe and a later run
       * resumes naturally. Retrying here keeps a brief outage — a pooler
       * recycling a connection, a failover — from discarding the work.
       */
      const persist = async () => {
        const existingId = await store.findBySourceExternalId(
          sourceId,
          job.externalId,
        );
        const match = findDuplicate(job, index, existingId ?? undefined, dedupeOptions);

        const result = await store.upsertJob({
          job,
          sourceId,
          mergeInto: match?.opportunityId,
          now: now(),
        });

        return { match, result };
      };

      let attempt = 0;
      let persisted: Awaited<ReturnType<typeof persist>> | null = null;

      for (;;) {
        try {
          persisted = await persist();
          break;
        } catch (error) {
          attempt++;
          if (attempt > PERSIST_RETRIES) {
            // Counted, named and carried into the run record rather than
            // aborting the whole run over one row.
            totals.itemsRejected++;
            failedWrites.push(job.externalId);
            await logger.warn("Gave up persisting a listing", {
              externalId: job.externalId,
              title: job.title,
              error: describeError(error),
            });
            break;
          }

          const delayMs = PERSIST_BACKOFF_MS * 2 ** (attempt - 1);
          await logger.warn("Write failed, retrying", {
            externalId: job.externalId,
            attempt,
            delayMs,
            error: describeError(error),
          });
          await sleep(delayMs);
        }
      }

      if (!persisted) continue;
      const { match, result } = persisted;

      switch (result.outcome) {
        case "created":
          totals.itemsCreated++;
          break;
        case "updated":
          totals.itemsUpdated++;
          break;
        case "unchanged":
          totals.itemsUnchanged++;
          break;
        case "reopened":
          totals.itemsReopened++;
          break;
      }

      // A match from anything other than the same source+id means two
      // sources described one job.
      if (match && match.reason !== "external-id") {
        totals.duplicatesMerged++;
        await logger.debug("Merged duplicate", {
          reason: match.reason,
          confidence: match.confidence,
          title: job.title,
        });
      }

      indexJob(index, job, result.opportunityId, dedupeOptions);
    }
  }

  /* ---------------------------- lifecycle ------------------------------ */

  /*
   * "Missing means closed" is only safe with a complete, successful picture
   * of the whole source. `closeMissing` matches on sourceId, so any board we
   * did not successfully read would have its listings closed by omission.
   *
   * Two ways that goes wrong, both guarded here:
   *   - a partial board selection (syncing one board of a source)
   *   - a board that failed mid-run
   *
   * Erring towards a stale open listing beats mass false closures.
   */
  const completePicture =
    totals.boardsAttempted > 0 &&
    totals.boardsSucceeded === totals.boardsAttempted &&
    isFullSourceSync;

  /*
   * A successful run that returned nothing is not evidence of nothing.
   *
   * The guards above ask "did every board succeed?" — and an API that has
   * been renamed, deprecated or silently gated answers 200 with an empty
   * array. Every board "succeeds", `completePicture` is true, and
   * `seenExternalIds` is empty, so `closeMissing` retires the source's
   * entire catalogue in one pass. That is the most damaging thing this
   * pipeline can do and it needs an affirmative signal to do it, not the
   * absence of an error.
   *
   * A source that has genuinely gone to zero stays open for one run and
   * is caught by the EMPTY status below, which is the right way to find
   * out: a human looks at it.
   */
  const sawNothing = seenExternalIds.length === 0;

  if (completePicture && sawNothing) {
    warnings.push(
      "Skipped close-missing: every board succeeded but returned zero listings, " +
        "which is more often a renamed or gated endpoint than a source with no jobs. " +
        "Existing listings are left open for a human to judge.",
    );
  }

  if (completePicture && !sawNothing) {
    /*
     * One more refusal, for the case every signal above calls healthy: a
     * source that still returns listings but has changed its external id
     * scheme. A migration, a new API version, an id that gained a prefix
     * — every stored listing looks gone and an equal number of new ones
     * appear, and closing on that empties the source and duplicates all
     * of it in one run.
     *
     * ## Why a ratio alone is not the test
     *
     * The first version of this refused whenever more than half the
     * listings were absent, and it fired on Jobicy in production: 56 of
     * 74 absent, 23 created. Jobicy is a remote-jobs board whose postings
     * genuinely turn over that fast, so the guard would have refused
     * every run forever and let dead listings pile up — protecting the
     * catalogue from an accuracy problem by giving it a different one.
     *
     * The signature of a renumbering is not "lots missing". It is **lots
     * missing and about as many created**, because the same jobs came
     * back wearing new identifiers. Genuine attrition looks different:
     * things leave and few arrive. Requiring both halves separates them,
     * and lets Jobicy retire its listings while still catching the case
     * this exists for.
     *
     * Below `MIN_TO_JUDGE` the ratio is noise — a board with three
     * listings can legitimately lose two — so small boards skip the test.
     */
    const MIN_TO_JUDGE = 20;
    const MAX_SHARE = 0.5;
    /** How much of the missing count must reappear as new rows to look like a renumbering. */
    const REPLACEMENT_SHARE = 0.5;

    // `liveBefore` was read before ingesting, so it is the catalogue this
    // run is judging — not that plus everything the run has just created,
    // which is what made a wholesale renumbering look like a 50% drop
    // instead of a 100% one.
    const live = liveBefore;
    const missing = await store.countMissingRefs(sourceId, seenExternalIds);

    const tooMany = live >= MIN_TO_JUDGE && missing > live * MAX_SHARE;
    const looksRenumbered = totals.itemsCreated >= missing * REPLACEMENT_SHARE;

    if (tooMany && looksRenumbered) {
      const share = Math.round((missing / live) * 100);
      warnings.push(
        `Skipped close-missing: ${missing} of ${live} listings (${share}%) were absent ` +
          `while ${totals.itemsCreated} new ones arrived. That pattern is a source ` +
          `changing its identifiers, not its jobs. Nothing was closed.`,
      );
      await logger.warn("Refused a mass closure", {
        sourceId,
        live,
        missing,
        created: totals.itemsCreated,
      });
    } else {
      totals.itemsClosed = await store.closeMissing({
        sourceId,
        seenExternalIds,
        now: now(),
      });
    }
  }

  if (!completePicture && totals.boardsAttempted > 0) {
    const reason = !isFullSourceSync
      ? `only ${boards.length} of ${enabledBoards.length} boards were in scope`
      : "not every board succeeded";

    warnings.push(
      `Skipped close-missing: ${reason}, so listings from boards this run did not read cannot be judged missing`,
    );
  }

  /**
   * Five distinct outcomes, because they call for five different responses.
   *
   *   UNCONFIGURED  nothing registered    -> register a board
   *   FAILED        no board usable       -> the source or our connector broke
   *   PARTIAL       some boards failed    -> look at which, and why
   *   EMPTY         fetched, zero items   -> the slug probably changed
   *   SUCCESS       fetched listings      -> nothing to do
   *
   * EMPTY in particular used to read as SUCCESS, which is how a board whose
   * company slug had been renamed would keep reporting healthy forever while
   * silently contributing nothing.
   */
  if (failedWrites.length > 0) {
    warnings.push(
      `${failedWrites.length} listing(s) could not be written after ${PERSIST_RETRIES} retries and are counted as rejected. They are safe to retry: writes are idempotent on (source, external id), so the next run will pick them up. Ids: ${failedWrites.slice(0, 20).join(", ")}${failedWrites.length > 20 ? ", …" : ""}`,
    );
  }

  const status: SyncStatus =
    totals.boardsAttempted === 0
      ? "UNCONFIGURED"
      : totals.boardsSucceeded === 0
        ? "FAILED"
        : totals.boardsSucceeded < totals.boardsAttempted
          ? "PARTIAL"
          : totals.itemsFetched === 0
            ? "EMPTY"
            : "SUCCESS";

  return finish({ status });

  /* ------------------------------ helpers ------------------------------ */

  async function finish(outcome: {
    status: SyncStatus;
    error?: string;
  }): Promise<SyncResult> {
    const finishedAt = now();
    const durationMs = Date.now() - startMs;

    await store.finishSyncRun(run.id, {
      ...totals,
      status: outcome.status,
      finishedAt,
      durationMs,
      warnings,
      error: outcome.error ?? null,
    });

    const failed = outcome.status === "FAILED";
    // A run that fetched nothing must not advance lastSuccessfulSyncAt;
    // otherwise an unconfigured source reads as freshly synced forever.
    // EMPTY counts as a successful fetch — the request worked, it just
    // returned nothing — so it does advance lastSuccessfulSyncAt.
    const succeeded =
      outcome.status === "SUCCESS" ||
      outcome.status === "PARTIAL" ||
      outcome.status === "EMPTY";
    const previousFailures = sourceRecord?.consecutiveFailures ?? 0;
    const consecutiveFailures = failed ? previousFailures + 1 : 0;

    await store.updateSourceHealth(sourceId, {
      consecutiveFailures,
      health: deriveHealth(outcome.status, consecutiveFailures),
      ...(failed
        ? { lastFailureAt: finishedAt, lastError: outcome.error ?? "Sync failed" }
        : succeeded
          ? { lastSuccessfulSyncAt: finishedAt, lastError: null }
          : {}),
    });

    return {
      runId: run.id,
      sourceId,
      status: outcome.status,
      ...totals,
      warnings,
      error: outcome.error,
      durationMs,
    };
  }
}

export function deriveHealth(
  status: SyncStatus,
  consecutiveFailures: number,
): "HEALTHY" | "DEGRADED" | "FAILING" | "UNKNOWN" {
  if (consecutiveFailures >= HEALTH_FAILING_AFTER) return "FAILING";
  if (consecutiveFailures >= HEALTH_DEGRADED_AFTER) return "DEGRADED";
  if (status === "PARTIAL") return "DEGRADED";
  // A board that returns nothing is not failing, but it is not fine either.
  if (status === "EMPTY") return "DEGRADED";
  if (status === "SUCCESS") return "HEALTHY";
  // UNCONFIGURED and RUNNING both mean "we do not know yet", which is
  // honest. Treating UNCONFIGURED as healthy is what hid five dead sources.
  return "UNKNOWN";
}

function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function makeLogger(
  store: IngestionStore,
  runId: string,
  onLog?: (level: string, message: string, context?: unknown) => void,
): ConnectorLogger & {
  debug: (m: string, c?: Record<string, unknown>) => Promise<void>;
  info: (m: string, c?: Record<string, unknown>) => Promise<void>;
  warn: (m: string, c?: Record<string, unknown>) => Promise<void>;
  error: (m: string, c?: Record<string, unknown>) => Promise<void>;
} {
  const write =
    (level: "debug" | "info" | "warn" | "error") =>
    async (message: string, context?: Record<string, unknown>) => {
      onLog?.(level, message, context);
      await store.log(runId, level, message, context);
    };

  return {
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
  };
}

/** Expire anything whose stated deadline has passed. Run on a schedule. */
export async function runExpiry(
  store: IngestionStore,
  now = new Date().toISOString(),
): Promise<number> {
  return store.expirePastDeadline(now);
}

export type { SyncRunRecord };
