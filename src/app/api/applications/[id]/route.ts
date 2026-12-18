import { NextResponse } from "next/server";

import { STAGE_VALUES } from "@/lib/taxonomy";
import { getPrisma } from "@/server/db";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireUser } from "@/server/session";
import { toDbStage, toUiStage } from "@/server/stages";
import { syncConfirmedApplications } from "@/server/engagement/store";
import { invalidateHighlights } from "@/server/highlights/sections";

export const dynamic = "force-dynamic";

/** Updates stage, note, link or the applied date. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const body = await request.json().catch(() => ({}));
  const db = getPrisma();

  /**
   * Scoped by userId as well as id.
   *
   * `id` addresses a row; it does not authorise access to it. Another
   * user's application id therefore matches nothing and returns 404 —
   * which is also the right answer to give an id-guesser, since it does
   * not confirm the row exists.
   */
  const existing = await db.application.findFirst({
    where: { id, userId: guard.user.id },
  });

  if (!existing) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const data: Record<string, unknown> = {};

  if (typeof body.stage === "string") {
    if (!STAGE_VALUES.includes(body.stage as never)) {
      return NextResponse.json(
        { error: `Unknown stage "${body.stage}"` },
        { status: 400 },
      );
    }
    data.stage = toDbStage(body.stage);

    // Reaching Applied stamps the date, unless one is already recorded.
    if (body.stage === "applied" && !existing.appliedAt) {
      data.appliedAt = new Date();
    }
  }

  if (typeof body.note === "string") data.note = body.note.slice(0, 2000);

  if (typeof body.link === "string" || body.link === null) {
    data.link = body.link ? String(body.link).slice(0, 500) : null;
  }

  if (typeof body.appliedAt === "string" || body.appliedAt === null) {
    if (body.appliedAt === null) {
      data.appliedAt = null;
    } else {
      const parsed = Date.parse(body.appliedAt);
      if (!Number.isNaN(parsed)) data.appliedAt = new Date(parsed);
    }
  }

  const updated = await db.application.update({ where: { id }, data });

  /*
   * The public "N people applied" counter is derived from these rows, so it
   * is recomputed whenever one of them moves. Derived rather than
   * incremented because a user can advance, retreat, correct or withdraw an
   * application, and only a recount stays right under all four.
   */
  await syncConfirmedApplications(updated.opportunityId, db);
  invalidateHighlights();

  return NextResponse.json({
    id: updated.id,
    stage: toUiStage(updated.stage),
    note: updated.note,
    link: updated.link,
    appliedAt: updated.appliedAt?.toISOString() ?? null,
    updatedAt: updated.updatedAt.toISOString(),
  });
}

/** Removes an application from the tracker. */
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  // deleteMany, not delete: scoped by userId, so another user's id is a
  // no-op rather than a deletion.
  const result = await getPrisma().application.deleteMany({
    where: { id, userId: guard.user.id },
  });

  /*
   * Report what happened. Answering `{deleted: true}` to a request that
   * deleted nothing was safe — the row was never at risk — but it told a
   * caller their delete worked when it had not, which is the kind of lie
   * a client builds optimistic UI on. 404 covers both "no such
   * application" and "not yours", deliberately: the two are the same
   * answer from outside, and distinguishing them would confirm that
   * someone else's id exists.
   */
  if (result.count === 0) {
    return NextResponse.json(
      { error: "No such application", code: "NOT_FOUND" },
      { status: 404 },
    );
  }

  return NextResponse.json({ deleted: true });
}
