import { NextResponse } from "next/server";

import { createStore } from "@/server/ingestion/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const limit = Number(new URL(request.url).searchParams.get("limit") ?? 50);
  const store = await createStore();
  return NextResponse.json({ runs: await store.listSyncRuns(limit) });
}
