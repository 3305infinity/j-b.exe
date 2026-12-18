import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireUser } from "@/server/session";
import { syncConfirmedApplications } from "@/server/engagement/store";
import { invalidateHighlights } from "@/server/highlights/sections";

export const dynamic = "force-dynamic";

/**
 * What the user thinks of one opportunity, and whether they have seen it.
 *
 * Four actions, mapped onto the models that already hold each one rather
 * than onto a new "feedback" table:
 *
 *   interested  -> Application at stage INTERESTED
 *   applied     -> Application at stage APPLIED, with appliedAt set
 *   save/unsave -> SavedOpportunity
 *   dismiss     -> DismissedOpportunity
 *   view        -> OpportunityView
 *
 * Reusing the existing models matters: "Applied" on this page and the
 * applications pipeline are the same fact, and storing it twice is how the
 * two end up disagreeing.
 *
 * Every write is scoped to the session user. The opportunity id is checked
 * against the catalogue before anything is written, so a client cannot
 * create rows pointing at ids that do not exist.
 */

const ACTIONS = [
  "view",
  "save",
  "unsave",
  "interested",
  "applied",
  "dismiss",
  "undismiss",
] as const;

type Action = (typeof ACTIONS)[number];

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const { id } = await context.params;

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    reason?: string;
  };

  const action = body.action as Action;
  if (!ACTIONS.includes(action)) {
    return NextResponse.json(
      { error: `action must be one of: ${ACTIONS.join(", ")}` },
      { status: 400 },
    );
  }

  /*
   * A view is not rate limited.
   *
   * It fires on every page open, so the user:write budget of 60/minute
   * would be spent by ordinary browsing and would then block the actions
   * that matter. It is also idempotent and writes one row per pair.
   */
  if (action !== "view") {
    const limited = await enforceRateLimit("user:write", guard.user.id);
    if (limited) return limited;
  }

  const db = getPrisma();
  const userId = guard.user.id;

  const exists = await db.opportunity.findFirst({
    where: { id, publication: "PUBLISHED" },
    select: { id: true },
  });

  if (!exists) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const now = new Date();

  switch (action) {
    case "view":
      await db.opportunityView.upsert({
        where: { userId_opportunityId: { userId, opportunityId: id } },
        create: { userId, opportunityId: id },
        update: { views: { increment: 1 }, viewedAt: now },
      });
      break;

    case "save":
      // Dismissing then saving is a change of mind, and the save has to
      // win — otherwise the listing is saved and still invisible.
      await db.dismissedOpportunity.deleteMany({
        where: { userId, opportunityId: id },
      });
      await db.savedOpportunity.upsert({
        where: { userId_opportunityId: { userId, opportunityId: id } },
        create: { userId, opportunityId: id },
        update: {},
      });
      break;

    case "unsave":
      await db.savedOpportunity.deleteMany({
        where: { userId, opportunityId: id },
      });
      break;

    case "interested":
      await db.application.upsert({
        where: { userId_opportunityId: { userId, opportunityId: id } },
        create: { userId, opportunityId: id, stage: "INTERESTED" },
        // Deliberately does not move a further-along application back to
        // INTERESTED. Clicking "interested" on something you already
        // interviewed for must not erase that.
        update: {},
      });
      break;

    case "applied": {
      const existing = await db.application.findUnique({
        where: { userId_opportunityId: { userId, opportunityId: id } },
        select: { appliedAt: true },
      });

      await db.application.upsert({
        where: { userId_opportunityId: { userId, opportunityId: id } },
        create: {
          userId,
          opportunityId: id,
          stage: "APPLIED",
          appliedAt: now,
        },
        update: {
          stage: "APPLIED",
          // Set once and then left alone: it records when they first told
          // us, and clicking the button again is not a second application.
          ...(existing?.appliedAt ? {} : { appliedAt: now }),
        },
      });

      /*
       * Move the public counter only when this is a new confirmation. A
       * recount is used rather than an increment, so clicking "I applied"
       * twice cannot add two — `appliedAt` is already set the second time
       * and the recount simply returns the same number.
       */
      await syncConfirmedApplications(id, db);
      invalidateHighlights();
      break;
    }

    case "dismiss": {
      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 200)
          : null;

      await db.dismissedOpportunity.upsert({
        where: { userId_opportunityId: { userId, opportunityId: id } },
        create: { userId, opportunityId: id, reason },
        update: { reason },
      });

      /*
       * Clear any unread notification about this listing. Telling someone
       * about a job they have just said no to, minutes after they said
       * so, is the behaviour that makes people disable notifications.
       */
      await db.notification.deleteMany({
        where: { userId, opportunityId: id, read: false },
      });
      break;
    }

    case "undismiss":
      await db.dismissedOpportunity.deleteMany({
        where: { userId, opportunityId: id },
      });
      break;
  }

  return NextResponse.json({ ok: true, action });
}
