import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { castVote, myVote, type ViewerIdentity } from "@/server/engagement/store";
import { invalidateHighlights } from "@/server/highlights/sections";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { getViewer } from "@/server/visitor";

export const dynamic = "force-dynamic";

/**
 * Thumbs up / thumbs down on one opportunity.
 *
 * POST with `{ "value": "UP" | "DOWN" }`. Sending the value already stored
 * clears the vote — the toggle is resolved from what the database holds, not
 * from a flag the client sent, so a replayed or double-fired request lands
 * on the same final state rather than flipping twice.
 *
 * Identity is a signed-in user where there is a session, and the signed
 * anonymous visitor cookie otherwise. The cookie authorises nothing; see
 * `server/visitor.ts`. Which identity was used is never returned, and the
 * response carries only aggregate totals plus the caller's own vote.
 */

const VALUES = ["UP", "DOWN"] as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;

  const body = (await request.json().catch(() => ({}))) as { value?: string };
  if (!VALUES.includes(body.value as (typeof VALUES)[number])) {
    return NextResponse.json(
      { error: `value must be one of: ${VALUES.join(", ")}` },
      { status: 400 },
    );
  }
  const value = body.value as (typeof VALUES)[number];

  // `create: true` — voting is the moment a visitor earns an identity.
  const viewer = await getViewer({ create: true });

  /*
   * Rate limited by whichever identity is in play. An anonymous visitor is
   * limited by their cookie, which they can discard — so the limit is not a
   * hard guarantee against a determined attacker, and is not relied on as
   * one. It is the cheap first barrier; the cap on how much votes can move
   * the trending score (see `trending.ts`) is the one that actually bounds
   * the damage.
   */
  const subject = viewer.user?.id ?? viewer.anonId;
  if (!subject) {
    return NextResponse.json({ error: "Could not identify the request." }, { status: 400 });
  }
  const limited = await enforceRateLimit("user:write", `vote:${subject}`);
  if (limited) return limited;

  const db = getPrisma();
  const exists = await db.opportunity.findFirst({
    where: { id, publication: "PUBLISHED" },
    select: { id: true },
  });
  if (!exists) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const identity: ViewerIdentity = viewer.user
    ? { kind: "user", userId: viewer.user.id, viewerKey: viewer.viewerKey! }
    : { kind: "anon", anonId: viewer.anonId!, viewerKey: viewer.viewerKey! };

  const state = await castVote(identity, id, value, db);

  /*
   * Votes feed the trending section, so a cached ranking is now potentially
   * stale. Dropping the cache is cheap — it is rebuilt on the next read.
   */
  invalidateHighlights();

  const response = NextResponse.json(state);
  if (viewer.issue) {
    response.cookies.set({
      name: viewer.issue.name,
      value: viewer.issue.value,
      maxAge: viewer.issue.maxAge,
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
    });
  }
  return response;
}

/**
 * The engagement summary for one listing, and the caller's own vote.
 *
 * Returns views and application counts alongside the votes because the
 * detail page needs all of them at once and a second round trip for two
 * integers is not worth its own endpoint.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  // Read-only: never mints a cookie for somebody who has only looked.
  const viewer = await getViewer({ create: false });
  const db = getPrisma();

  const row = await db.opportunityEngagement.findUnique({
    where: { opportunityId: id },
    select: {
      upvotes: true,
      downvotes: true,
      views: true,
      applyClicks: true,
      confirmedApplications: true,
    },
  });

  let mine = null;
  if (viewer.user) {
    mine = await myVote(
      { kind: "user", userId: viewer.user.id, viewerKey: viewer.viewerKey! },
      id,
      db,
    );
  } else if (viewer.anonId) {
    mine = await myVote(
      { kind: "anon", anonId: viewer.anonId, viewerKey: viewer.viewerKey! },
      id,
      db,
    );
  }

  return NextResponse.json({
    up: row?.upvotes ?? 0,
    down: row?.downvotes ?? 0,
    views: row?.views ?? 0,
    applyClicks: row?.applyClicks ?? 0,
    confirmedApplications: row?.confirmedApplications ?? 0,
    mine,
  });
}
