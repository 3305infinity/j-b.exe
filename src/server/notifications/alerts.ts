import "server-only";

import type { Alert, Prisma, PrismaClient } from "@prisma/client";

import { PrismaCatalogRepository } from "@/server/catalog/prisma-catalog";
import { parseExploreFilters } from "@/server/catalog/query";
import type { CatalogJob } from "@/server/catalog/types";
import { buildWhere } from "@/server/catalog/where";
import { getPrisma } from "@/server/db";
import { raise } from "@/server/notifications/dispatch";

/**
 * Running saved searches, and telling people what they turned up.
 *
 * ## The watermark is the whole problem
 *
 * A saved search re-run on a schedule will, by default, report the same
 * results every time. Three things stop that here:
 *
 *   1. Candidates must have entered the catalogue strictly after
 *      `alert.lastRunAt`. That is a `createdAt` comparison in SQL, not a
 *      post-filter, so an alert whose query matches ten thousand listings
 *      still only loads the new ones.
 *
 *   2. The watermark advances **only after a successful scan**, and to the
 *      time the scan started rather than the time it finished. A listing
 *      ingested mid-scan is reported next time instead of being skipped.
 *
 *   3. The notification's `dedupeKey` names the alert and the newest
 *      listing, so even a watermark that fails to advance — a crash between
 *      the notification and the update — cannot produce a second message.
 *
 * Any one of these alone leaks duplicates. Together they are why an alert
 * can be retried freely.
 */

/** Listings named in one alert notification before it summarises instead. */
const MAX_NAMED = 5;
/** Candidates loaded per alert run. A bound, not a page size. */
const SCAN_LIMIT = 50;

export interface AlertRunResult {
  alertId: string;
  name: string;
  /** New listings matching the saved search since the watermark. */
  found: number;
  /** True when a notification was recorded. */
  notified: boolean;
  /** Why nothing was sent, when nothing was. */
  skipped: string | null;
}

/**
 * The minimum gap between two notifications from one alert.
 *
 * A frequency is a promise about interruption, and it has to hold even
 * when the scheduler runs early, runs twice, or is kicked by hand.
 */
const FREQUENCY_FLOOR_MS: Record<string, number> = {
  INSTANT: 0,
  DAILY: 20 * 60 * 60_000,
  WEEKLY: 6.5 * 24 * 60 * 60_000,
  OFF: Number.POSITIVE_INFINITY,
};

function dueNow(alert: Alert, now: Date): boolean {
  const floor = FREQUENCY_FLOOR_MS[alert.frequency] ?? 0;
  if (!Number.isFinite(floor)) return false;
  if (!alert.lastNotifiedAt) return true;
  return now.getTime() - alert.lastNotifiedAt.getTime() >= floor;
}

/**
 * Finds what is new for one saved search.
 *
 * Pure read. Separated from `runAlert` so the same selection can be shown
 * on screen ("3 new since Tuesday") without sending anything.
 */
export async function newMatchesFor(
  alert: Alert,
  options: { db?: PrismaClient; now?: Date } = {},
): Promise<CatalogJob[]> {
  const db = options.db ?? getPrisma();

  const filters = parseExploreFilters(new URLSearchParams(alert.query));

  /*
   * The watermark is applied in SQL, and the ordering matches it.
   *
   * The first version of this ran the saved search through `searchExplore`
   * with `sort: "recent"` and then filtered the page by `createdAt`. That
   * is wrong in a way that hides itself: "recent" orders by the
   * *employer's* `postedAt`, while the watermark is on when the listing
   * entered *our* catalogue. A job ingested an hour ago but posted three
   * weeks back — or carrying no posting date at all, which sorts last —
   * never appeared in the scanned window, so the alert silently missed it
   * while reporting a clean run.
   *
   * Ordering by `createdAt` and cutting at the watermark in the database
   * also means the scan loads only genuinely new rows, instead of loading
   * fifty and discarding most of them.
   */
  const since = alert.lastRunAt ?? new Date(0);

  const dismissedRows = await db.dismissedOpportunity.findMany({
    where: { userId: alert.userId },
    select: { opportunityId: true },
  });

  const where: Prisma.OpportunityWhereInput = {
    AND: [
      buildWhere(filters),
      // Strictly after: a listing created in the same millisecond as the
      // last run was already considered.
      { createdAt: { gt: since } },
      // "Not interested" means not interested here either. An alert that
      // keeps re-offering a dismissed listing is the fastest way to make
      // someone turn alerts off.
      ...(dismissedRows.length > 0
        ? [
            {
              id: { notIn: dismissedRows.map((d) => d.opportunityId) },
            } satisfies Prisma.OpportunityWhereInput,
          ]
        : []),
    ],
  };

  const rows = await db.opportunity.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: SCAN_LIMIT,
    select: { id: true },
  });

  if (rows.length === 0) return [];

  return new PrismaCatalogRepository(db).getManyByIds(rows.map((r) => r.id));
}

function describe(name: string, jobs: CatalogJob[]): string {
  const named = jobs.slice(0, MAX_NAMED).map((job) => {
    const where = job.location ? ` — ${job.location}` : "";
    return `• ${job.title} at ${job.companyName}${where}`;
  });

  const rest = jobs.length - named.length;

  return [
    `${jobs.length} new ${jobs.length === 1 ? "result" : "results"} for “${name}”.`,
    "",
    ...named,
    ...(rest > 0 ? ["", `…and ${rest} more.`] : []),
  ].join("\n");
}

/**
 * Runs one saved search and notifies if it found anything.
 *
 * The watermark advances even when nothing was found, so an alert that
 * matches nothing does not re-scan the same window forever.
 */
export async function runAlert(
  alert: Alert,
  options: { db?: PrismaClient; now?: Date } = {},
): Promise<AlertRunResult> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();
  const startedAt = now;

  const base = { alertId: alert.id, name: alert.name };

  if (!alert.enabled) {
    return { ...base, found: 0, notified: false, skipped: "disabled" };
  }

  const matches = await newMatchesFor(alert, { db, now });

  if (matches.length === 0) {
    await db.alert.update({
      where: { id: alert.id },
      data: { lastRunAt: startedAt },
    });
    return { ...base, found: 0, notified: false, skipped: null };
  }

  if (!dueNow(alert, now)) {
    /*
     * Found results, but it is not time to interrupt. The watermark is
     * deliberately NOT advanced: these listings are still new and will be
     * reported in the next message that is due. Advancing here would mean
     * a weekly alert silently dropped six days of results.
     */
    return {
      ...base,
      found: matches.length,
      notified: false,
      skipped: `held until the next ${alert.frequency.toLowerCase()} send`,
    };
  }

  const newest = matches[0];

  const result = await raise(
    {
      userId: alert.userId,
      kind: "SAVED_SEARCH",
      title:
        matches.length === 1
          ? `New result for “${alert.name}”`
          : `${matches.length} new results for “${alert.name}”`,
      body: describe(alert.name, matches),
      href: `/explore?${alert.query}`,
      opportunityId: newest.id,
      // Names the alert and the high-water listing: re-running the same
      // scan produces the same key and writes nothing.
      dedupeKey: `saved-search:${alert.id}:${newest.id}`,
    },
    db,
    now,
  );

  await db.alert.update({
    where: { id: alert.id },
    data: {
      lastRunAt: startedAt,
      lastSeenJob: newest.id,
      ...(result.duplicate ? {} : { lastNotifiedAt: now }),
    },
  });

  return {
    ...base,
    found: matches.length,
    notified: !result.duplicate,
    skipped: result.duplicate ? "already notified" : null,
  };
}

/**
 * Runs every enabled saved search.
 *
 * Alerts are run one at a time on purpose. The pooler allows fifteen
 * connections for the whole project and each alert is several queries; a
 * `Promise.all` over every user's alerts is exactly the pattern that took
 * the sections endpoint down.
 */
export async function runAllAlerts(
  options: {
    db?: PrismaClient;
    now?: Date;
    frequencies?: Alert["frequency"][];
  } = {},
): Promise<AlertRunResult[]> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();

  const alerts = await db.alert.findMany({
    where: {
      enabled: true,
      ...(options.frequencies ? { frequency: { in: options.frequencies } } : {}),
    },
    orderBy: { createdAt: "asc" },
  });

  const out: AlertRunResult[] = [];

  for (const alert of alerts) {
    try {
      out.push(await runAlert(alert, { db, now }));
    } catch (error) {
      // One broken saved search — a query string that no longer parses,
      // say — must not stop every other user's alerts.
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[alerts] ${alert.id} failed: ${message}`);
      out.push({
        alertId: alert.id,
        name: alert.name,
        found: 0,
        notified: false,
        skipped: `failed: ${message}`,
      });
    }
  }

  return out;
}
