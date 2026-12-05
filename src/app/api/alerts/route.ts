import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * Saved searches.
 *
 * **Nothing delivers these yet.** The rows are real and user-owned, and the
 * UI says so plainly rather than implying a notification is coming. An alert
 * that silently never fires would be worse than no alert feature, because a
 * user would stop checking manually.
 */

const MAX_ALERTS = 20;

function toAlert(row: {
  id: string;
  name: string;
  query: string;
  enabled: boolean;
  lastRunAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    name: row.name,
    query: row.query,
    enabled: row.enabled,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function GET() {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const rows = await getPrisma().alert.findMany({
    where: { userId: guard.user.id },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({
    items: rows.map(toAlert),
    total: rows.length,
    /** The UI reads this instead of promising delivery. */
    deliveryEnabled: false,
  });
}

export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const body = (await request.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;

  const name = String(body.name ?? "").trim().slice(0, 100);
  const query = String(body.query ?? "").trim().slice(0, 1000);

  if (!name) {
    return NextResponse.json({ error: "A name is required" }, { status: 400 });
  }

  const db = getPrisma();

  const existing = await db.alert.count({ where: { userId: guard.user.id } });
  if (existing >= MAX_ALERTS) {
    return NextResponse.json(
      { error: `You can keep up to ${MAX_ALERTS} saved searches` },
      { status: 400 },
    );
  }

  const created = await db.alert.create({
    data: { userId: guard.user.id, name, query },
  });

  return NextResponse.json(toAlert(created));
}

export async function DELETE(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  // Scoped by userId: another user's alert id deletes nothing.
  await getPrisma().alert.deleteMany({
    where: { id, userId: guard.user.id },
  });

  return NextResponse.json({ deleted: true });
}
