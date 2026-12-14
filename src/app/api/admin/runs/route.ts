import { NextResponse } from "next/server";

import { requireAdmin } from "@/server/session";
import { createStore } from "@/server/ingestion/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limit = Number(new URL(request.url).searchParams.get("limit") ?? 50);
  const store = await createStore();
  return NextResponse.json({ runs: await store.listSyncRuns(limit) });
}
