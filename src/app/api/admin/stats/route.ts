import { NextResponse } from "next/server";

import { requireAdmin } from "@/server/session";
import { SOURCE_CATALOG } from "@/lib/sources/catalog";
import { createStore } from "@/server/ingestion/store";
import { isDatabaseConfigured } from "@/server/db";
import { isQueueEnabled } from "@/server/queue";

export const dynamic = "force-dynamic";

/** Everything the admin dashboard needs in one call. */
export async function GET() {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const store = await createStore();

  const [sources, counts, runs, discovered] = await Promise.all([
    store.listSources(),
    store.countOpportunities(),
    store.listSyncRuns(20),
    store.listDiscoveredCompanies(20),
  ]);

  const boards = await Promise.all(
    sources.map(async (source) => ({
      sourceId: source.id,
      boards: await store.listBoards(source.id),
    })),
  );

  const boardsBySource = Object.fromEntries(
    boards.map((b) => [b.sourceId, b.boards]),
  );

  const staleThreshold = Date.now() - 24 * 60 * 60 * 1000;
  const stale = sources.filter((s) => {
    if (!s.enabled) return false;
    if (SOURCE_CATALOG.find((m) => m.id === s.id)?.kind === "PLACEHOLDER") {
      return false;
    }
    if (!s.lastSuccessfulSyncAt) return true;
    return Date.parse(s.lastSuccessfulSyncAt) < staleThreshold;
  });

  return NextResponse.json({
    environment: {
      database: isDatabaseConfigured(),
      queue: isQueueEnabled(),
      store: process.env.INGESTION_STORE ?? "memory",
    },
    catalog: counts,
    sources: sources.map((s) => ({
      ...s,
      meta: SOURCE_CATALOG.find((m) => m.id === s.id) ?? null,
      boards: boardsBySource[s.id] ?? [],
    })),
    staleSourceIds: stale.map((s) => s.id),
    runs,
    discovered,
  });
}
