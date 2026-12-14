import { NextResponse } from "next/server";

import { requireAdmin } from "@/server/session";
import { getConnector } from "@/server/ingestion/registry";
import { createStore } from "@/server/ingestion/store";

export const dynamic = "force-dynamic";

/** Registers a board under a source, after validating the identifier. */
export async function POST(request: Request) {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const body = await request.json().catch(() => ({}));
  const { sourceId, boardIdentifier, companyName } = body as {
    sourceId?: string;
    boardIdentifier?: string;
    companyName?: string;
  };

  if (!sourceId || !boardIdentifier) {
    return NextResponse.json(
      { error: "sourceId and boardIdentifier are required" },
      { status: 400 },
    );
  }

  const connector = getConnector(sourceId);
  if (!connector) {
    return NextResponse.json(
      { error: `Unknown source: ${sourceId}` },
      { status: 404 },
    );
  }

  const validation = connector.validateBoard(boardIdentifier);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.reason }, { status: 400 });
  }

  const store = await createStore();
  const board = await store.addBoard({
    sourceId,
    boardIdentifier,
    companyName,
    enabled: true,
  });

  return NextResponse.json({ board });
}
