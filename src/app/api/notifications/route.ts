import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * The signed-in user's notifications.
 *
 * Replaces a browser-local list that was never written to by anything on
 * the server, so a notification raised by a background job could not be
 * seen at all.
 *
 * ## What is not returned
 *
 * Delivery rows carry a channel and an error string. The channel is
 * returned — "this also went to your email" is useful. The error is not:
 * it is for the operator, it can quote a provider's response, and nothing
 * the user can do depends on it.
 *
 * No email address appears in any response here. The user's own address is
 * already on `/api/me`; repeating it in a notification payload would put it
 * in a second place that has to stay correct.
 */

const MAX_PAGE = 50;

export async function GET(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const params = new URL(request.url).searchParams;
  const unreadOnly = params.get("unread") === "1";
  const limit = Math.min(
    Math.max(Number(params.get("limit") ?? 30) || 30, 1),
    MAX_PAGE,
  );

  const db = getPrisma();

  const [rows, unreadCount] = await Promise.all([
    db.notification.findMany({
      where: { userId: guard.user.id, ...(unreadOnly ? { read: false } : {}) },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        kind: true,
        title: true,
        body: true,
        href: true,
        read: true,
        createdAt: true,
        deliveries: { select: { channel: true, status: true } },
      },
    }),
    db.notification.count({ where: { userId: guard.user.id, read: false } }),
  ]);

  return NextResponse.json({
    items: rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      href: row.href,
      read: row.read,
      createdAt: row.createdAt.toISOString(),
      /** Where this went, so "I got the email too" is explicable. */
      channels: row.deliveries
        .filter((d) => d.status === "SENT")
        .map((d) => d.channel),
    })),
    unreadCount,
    total: rows.length,
  });
}

/** Marks notifications read. `all: true`, or a list of ids. */
export async function PATCH(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const body = (await request.json().catch(() => ({}))) as {
    ids?: unknown;
    all?: unknown;
  };

  const db = getPrisma();

  if (body.all === true) {
    const result = await db.notification.updateMany({
      where: { userId: guard.user.id, read: false },
      data: { read: true },
    });
    return NextResponse.json({ updated: result.count });
  }

  const ids = Array.isArray(body.ids)
    ? body.ids.filter((v): v is string => typeof v === "string").slice(0, 100)
    : [];

  if (ids.length === 0) {
    return NextResponse.json(
      { error: "Pass ids: string[] or all: true" },
      { status: 400 },
    );
  }

  // Scoped by userId as well as by id: another user's notification id
  // matches nothing and updates nothing.
  const result = await db.notification.updateMany({
    where: { id: { in: ids }, userId: guard.user.id },
    data: { read: true },
  });

  return NextResponse.json({ updated: result.count });
}

/** Deletes notifications. Same scoping rule as PATCH. */
export async function DELETE(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const params = new URL(request.url).searchParams;
  const id = params.get("id");

  const db = getPrisma();

  if (params.get("all") === "1") {
    const result = await db.notification.deleteMany({
      where: { userId: guard.user.id },
    });
    return NextResponse.json({ deleted: result.count });
  }

  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  const result = await db.notification.deleteMany({
    where: { id, userId: guard.user.id },
  });

  // 404 rather than a cheerful 200 for a row that was not ours to delete:
  // reporting success for work that did not happen is a lie to the client.
  if (result.count === 0) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return NextResponse.json({ deleted: result.count });
}
