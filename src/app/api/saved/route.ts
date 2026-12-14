import { NextResponse } from "next/server";

import { createCatalog } from "@/server/catalog";
import { toCard } from "@/server/catalog/card";
import { getPrisma } from "@/server/db";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * The signed-in user's shortlist.
 *
 * Every query is scoped by the id on the session, never by anything the
 * client sent. There is no code path here that can read another user's rows.
 */

/** Bookmarked jobs, newest first. */
export async function GET() {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const rows = await getPrisma().savedOpportunity.findMany({
    where: { userId: guard.user.id },
    orderBy: { createdAt: "desc" },
    select: { opportunityId: true, createdAt: true },
  });

  const catalog = await createCatalog();
  const items = [];

  for (const row of rows) {
    const job = await catalog.getById(row.opportunityId);
    // A job dropped from the catalog leaves a dangling bookmark. Skip it
    // rather than failing the whole list.
    // Same card projection as Explore, so one component renders both.
    if (job) items.push({ ...toCard(job), savedAt: row.createdAt.toISOString() });
  }

  return NextResponse.json({
    items,
    ids: rows.map((r) => r.opportunityId),
    total: items.length,
  });
}

/** Saves a job. Idempotent. */
export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const body = await request.json().catch(() => ({}));
  const opportunityId = String(body.opportunityId ?? "");

  if (!opportunityId) {
    return NextResponse.json(
      { error: "opportunityId is required" },
      { status: 400 },
    );
  }

  const catalog = await createCatalog();
  if (!(await catalog.getById(opportunityId))) {
    return NextResponse.json(
      { error: "That opportunity is not in the catalog" },
      { status: 404 },
    );
  }

  await getPrisma().savedOpportunity.upsert({
    where: {
      userId_opportunityId: { userId: guard.user.id, opportunityId },
    },
    create: { userId: guard.user.id, opportunityId },
    update: {},
  });

  return NextResponse.json({ saved: true, opportunityId });
}

/**
 * Removes a bookmark, or the whole shortlist with `?all=true`.
 *
 * Succeeds even when nothing was saved. Clearing everything requires the
 * explicit `all` flag rather than a missing id, so a malformed request can
 * never wipe the list by accident.
 */
export async function DELETE(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const params = new URL(request.url).searchParams;

  if (params.get("all") === "true") {
    const { count } = await getPrisma().savedOpportunity.deleteMany({
      where: { userId: guard.user.id },
    });
    return NextResponse.json({ cleared: count });
  }

  const opportunityId = params.get("opportunityId") ?? "";

  if (!opportunityId) {
    return NextResponse.json(
      { error: "opportunityId is required" },
      { status: 400 },
    );
  }

  // Scoped by userId, so passing someone else's row id deletes nothing.
  await getPrisma().savedOpportunity.deleteMany({
    where: { userId: guard.user.id, opportunityId },
  });

  return NextResponse.json({ saved: false, opportunityId });
}
