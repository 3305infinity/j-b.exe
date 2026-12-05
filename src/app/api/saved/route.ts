import { NextResponse } from "next/server";

import { createCatalog } from "@/server/catalog";
import { toCard } from "@/server/catalog/card";
import { getPrisma } from "@/server/db";
import { getOrCreateSessionUser, getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

/** The visitor's bookmarked jobs, newest first. */
export async function GET() {
  const user = await getSessionUser();

  // No session yet means nothing saved. Deliberately does not create a user,
  // so a crawler cannot fill the table with empty rows.
  if (!user) return NextResponse.json({ items: [], ids: [], total: 0 });

  const rows = await getPrisma().savedOpportunity.findMany({
    where: { userId: user.id },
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

  const user = await getOrCreateSessionUser();

  await getPrisma().savedOpportunity.upsert({
    where: { userId_opportunityId: { userId: user.id, opportunityId } },
    create: { userId: user.id, opportunityId },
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
  const params = new URL(request.url).searchParams;

  if (params.get("all") === "true") {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ cleared: 0 });

    const { count } = await getPrisma().savedOpportunity.deleteMany({
      where: { userId: user.id },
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

  const user = await getSessionUser();
  if (user) {
    await getPrisma().savedOpportunity.deleteMany({
      where: { userId: user.id, opportunityId },
    });
  }

  return NextResponse.json({ saved: false, opportunityId });
}
