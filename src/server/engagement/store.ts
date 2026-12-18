import "server-only";

import type { Prisma, PrismaClient, VoteValue } from "@prisma/client";

import { getPrisma } from "@/server/db";

/**
 * Writing community engagement: votes, unique views, apply click-throughs.
 *
 * ## The rule every function here follows
 *
 * **The unique index is the deduplication.** Not a read-then-write in the
 * handler — two concurrent requests both read "no row yet" and both insert,
 * which is exactly the double-count these endpoints are most exposed to.
 * Every operation below either relies on a unique constraint rejecting the
 * second writer, or does its read and its write inside one transaction.
 *
 * ## Counters
 *
 * `OpportunityEngagement` is a cache of things derivable from the event
 * tables. It is moved only by `increment`/`decrement`, inside the same
 * transaction as the event row it describes, so a counter cannot drift from
 * its events when two requests land together. Nothing ever writes a counter
 * to a value computed in application code from a value it read earlier.
 */

export type ViewerIdentity =
  | { kind: "user"; userId: string; viewerKey: string }
  | { kind: "anon"; anonId: string; viewerKey: string };

/** Today in UTC, as the `YYYY-MM-DD` deduplication window. */
export function dayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Make sure the counter row exists before incrementing it. */
async function ensureEngagement(
  tx: Prisma.TransactionClient,
  opportunityId: string,
): Promise<void> {
  await tx.opportunityEngagement.upsert({
    where: { opportunityId },
    create: { opportunityId },
    update: {},
  });
}

export interface VoteState {
  up: number;
  down: number;
  /** What this viewer's vote is now, after the operation. */
  mine: VoteValue | null;
}

/**
 * Cast, change, or clear one viewer's vote.
 *
 * Passing the value the viewer has already cast removes it — that is the
 * "click the same button again" behaviour, resolved on the server from
 * stored state rather than from a flag the client sent, so a replayed
 * request cannot toggle something the user did not toggle.
 *
 * Returns the fresh totals, so the caller never has to read them back.
 */
export async function castVote(
  identity: ViewerIdentity,
  opportunityId: string,
  value: VoteValue,
  db: PrismaClient = getPrisma(),
): Promise<VoteState> {
  const who =
    identity.kind === "user"
      ? { userId: identity.userId }
      : { anonId: identity.anonId };

  return db.$transaction(async (tx) => {
    await ensureEngagement(tx, opportunityId);

    const existing = await tx.opportunityVote.findFirst({
      where: { opportunityId, ...who },
    });

    if (!existing) {
      await tx.opportunityVote.create({
        data: { opportunityId, ...who, value },
      });
      await tx.opportunityEngagement.update({
        where: { opportunityId },
        data: value === "UP" ? { upvotes: { increment: 1 } } : { downvotes: { increment: 1 } },
      });
      return readVoteState(tx, opportunityId, value);
    }

    if (existing.value === value) {
      // Same button again: clear it.
      await tx.opportunityVote.delete({ where: { id: existing.id } });
      await tx.opportunityEngagement.update({
        where: { opportunityId },
        data: value === "UP" ? { upvotes: { decrement: 1 } } : { downvotes: { decrement: 1 } },
      });
      return readVoteState(tx, opportunityId, null);
    }

    // Changed their mind: one row moves, two counters move with it.
    await tx.opportunityVote.update({
      where: { id: existing.id },
      data: { value },
    });
    await tx.opportunityEngagement.update({
      where: { opportunityId },
      data:
        value === "UP"
          ? { upvotes: { increment: 1 }, downvotes: { decrement: 1 } }
          : { downvotes: { increment: 1 }, upvotes: { decrement: 1 } },
    });
    return readVoteState(tx, opportunityId, value);
  });
}

async function readVoteState(
  tx: Prisma.TransactionClient,
  opportunityId: string,
  mine: VoteValue | null,
): Promise<VoteState> {
  const row = await tx.opportunityEngagement.findUnique({
    where: { opportunityId },
    select: { upvotes: true, downvotes: true },
  });
  return { up: row?.upvotes ?? 0, down: row?.downvotes ?? 0, mine };
}

/** This viewer's current vote, or null. */
export async function myVote(
  identity: ViewerIdentity,
  opportunityId: string,
  db: PrismaClient = getPrisma(),
): Promise<VoteValue | null> {
  const who =
    identity.kind === "user" ? { userId: identity.userId } : { anonId: identity.anonId };
  const row = await db.opportunityVote.findFirst({
    where: { opportunityId, ...who },
    select: { value: true },
  });
  return row?.value ?? null;
}

export interface ViewResult {
  /** True when this request was the first from this viewer today. */
  counted: boolean;
  views: number;
}

/**
 * Record a detail-page view, at most once per viewer per listing per day.
 *
 * The insert is attempted unconditionally and a unique-constraint violation
 * is read as "already counted today". That ordering matters: checking first
 * and inserting after leaves a window in which a double-submitted request
 * counts twice, and this is the endpoint a refresh loop hits hardest.
 */
export async function recordView(
  viewerKey: string,
  opportunityId: string,
  db: PrismaClient = getPrisma(),
  now = new Date(),
): Promise<ViewResult> {
  const day = dayKey(now);

  try {
    const views = await db.$transaction(async (tx) => {
      await tx.opportunityViewEvent.create({
        data: { opportunityId, viewerKey, day },
      });
      await ensureEngagement(tx, opportunityId);
      const row = await tx.opportunityEngagement.update({
        where: { opportunityId },
        data: { views: { increment: 1 } },
        select: { views: true },
      });
      return row.views;
    });
    return { counted: true, views };
  } catch (error) {
    if (isUniqueViolation(error)) {
      const row = await db.opportunityEngagement.findUnique({
        where: { opportunityId },
        select: { views: true },
      });
      return { counted: false, views: row?.views ?? 0 };
    }
    throw error;
  }
}

/**
 * Record that a viewer followed the Apply link out.
 *
 * **Not an application.** It says somebody opened the employer's form, which
 * is a different and much weaker fact than having applied, and the two are
 * surfaced separately everywhere. Repeated clicks by the same viewer move
 * `lastAt` and leave the counter alone.
 */
export async function recordApplyClick(
  viewerKey: string,
  opportunityId: string,
  db: PrismaClient = getPrisma(),
  now = new Date(),
): Promise<{ counted: boolean; applyClicks: number }> {
  try {
    const clicks = await db.$transaction(async (tx) => {
      await tx.opportunityApplyClick.create({
        data: { opportunityId, viewerKey, createdAt: now, lastAt: now },
      });
      await ensureEngagement(tx, opportunityId);
      const row = await tx.opportunityEngagement.update({
        where: { opportunityId },
        data: { applyClicks: { increment: 1 } },
        select: { applyClicks: true },
      });
      return row.applyClicks;
    });
    return { counted: true, applyClicks: clicks };
  } catch (error) {
    if (isUniqueViolation(error)) {
      await db.opportunityApplyClick.updateMany({
        where: { opportunityId, viewerKey },
        data: { lastAt: now },
      });
      const row = await db.opportunityEngagement.findUnique({
        where: { opportunityId },
        select: { applyClicks: true },
      });
      return { counted: false, applyClicks: row?.applyClicks ?? 0 };
    }
    throw error;
  }
}

/**
 * Recount confirmed applications for one listing from the tracker.
 *
 * Derived rather than incremented, deliberately. A user can move an
 * application backwards and forwards through the pipeline, withdraw it, or
 * correct a mistake, and every one of those is a change to the same row —
 * so the only number that stays right under all of them is one counted from
 * the rows themselves. `Application.appliedAt` is the confirmation signal;
 * it is null until the person says they applied and is never inferred from
 * a stage change.
 */
export async function syncConfirmedApplications(
  opportunityId: string,
  db: PrismaClient = getPrisma(),
): Promise<number> {
  const confirmed = await db.application.count({
    where: { opportunityId, appliedAt: { not: null } },
  });
  await db.opportunityEngagement.upsert({
    where: { opportunityId },
    create: { opportunityId, confirmedApplications: confirmed },
    update: { confirmedApplications: confirmed },
  });
  return confirmed;
}

/** Prisma's unique-constraint code, without importing the error class. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}
