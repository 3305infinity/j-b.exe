import { NextResponse } from "next/server";

import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireAdmin } from "@/server/session";
import { runSync } from "@/server/ingestion/pipeline";
import { getConnector } from "@/server/ingestion/registry";
import { createStore } from "@/server/ingestion/store";
import { QUEUE_NAMES, enqueue, isQueueEnabled } from "@/server/queue";

export const dynamic = "force-dynamic";

/**
 * Triggers a sync for one source.
 *
 * Prefers the queue when Redis is configured, so a long run does not block
 * the request. Falls back to running inline otherwise, which is what makes
 * the dashboard usable in development.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:sync", guard.user.id);
  if (limited) return limited;

  const { id } = await params;

  const connector = getConnector(id);
  if (!connector) {
    return NextResponse.json({ error: `Unknown source: ${id}` }, { status: 404 });
  }

  if (connector.meta.kind === "PLACEHOLDER") {
    return NextResponse.json(
      {
        error: `${connector.meta.label} has no working connector.`,
        accessRequirement: connector.meta.accessRequirement,
      },
      { status: 409 },
    );
  }

  const body = await request.json().catch(() => ({}));
  const limitPerBoard =
    typeof body.limitPerBoard === "number" ? body.limitPerBoard : undefined;

  if (isQueueEnabled()) {
    await enqueue(QUEUE_NAMES.ingestion, { sourceId: id, limitPerBoard });
    return NextResponse.json({ queued: true, sourceId: id });
  }

  const store = await createStore();
  const result = await runSync({ sourceId: id, store, limitPerBoard });

  return NextResponse.json({ queued: false, result });
}
