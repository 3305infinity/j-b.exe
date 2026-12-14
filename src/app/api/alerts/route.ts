import { NextResponse } from "next/server";

import { emailDeliveryConfigured } from "@/server/auth/email";
import { getPrisma } from "@/server/db";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * Saved searches.
 *
 * These now run: `server/notifications/alerts` scans each one on its own
 * frequency band and raises a notification for genuinely new results. The
 * watermark logic that stops a re-run re-announcing the same listings lives
 * there, not here.
 *
 * `deliveryEnabled` still tells the UI the truth about this deployment —
 * in-app always works, but email only leaves the machine when a transport
 * is configured, and the UI must not promise an inbox it cannot reach.
 */

const MAX_ALERTS = 20;

const FREQUENCIES = ["INSTANT", "DAILY", "WEEKLY", "OFF"] as const;
type Frequency = (typeof FREQUENCIES)[number];

function toAlert(row: {
  id: string;
  name: string;
  query: string;
  enabled: boolean;
  frequency: string;
  lastRunAt: Date | null;
  lastNotifiedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    name: row.name,
    query: row.query,
    enabled: row.enabled,
    frequency: row.frequency,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastNotifiedAt: row.lastNotifiedAt?.toISOString() ?? null,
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
    frequencies: FREQUENCIES,
    /** In-app delivery always works; email depends on the deployment. */
    deliveryEnabled: true,
    emailDelivers: emailDeliveryConfigured(),
  });
}

/** Changes frequency or enablement on one saved search. */
export async function PATCH(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const body = (await request.json().catch(() => ({}))) as {
    id?: unknown;
    enabled?: unknown;
    frequency?: unknown;
    name?: unknown;
  };

  const id = typeof body.id === "string" ? body.id : "";
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  if (
    body.frequency !== undefined &&
    !FREQUENCIES.includes(body.frequency as Frequency)
  ) {
    return NextResponse.json(
      { error: `frequency must be one of: ${FREQUENCIES.join(", ")}` },
      { status: 400 },
    );
  }

  const db = getPrisma();

  // updateMany scoped by userId: another user's id matches nothing.
  const result = await db.alert.updateMany({
    where: { id, userId: guard.user.id },
    data: {
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(body.frequency !== undefined
        ? { frequency: body.frequency as Frequency }
        : {}),
      ...(typeof body.name === "string" && body.name.trim()
        ? { name: body.name.trim().slice(0, 100) }
        : {}),
    },
  });

  if (result.count === 0) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const row = await db.alert.findUnique({ where: { id } });
  return NextResponse.json(row ? toAlert(row) : { ok: true });
}

export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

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

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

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
