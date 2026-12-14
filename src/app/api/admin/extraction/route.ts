import { NextResponse } from "next/server";

import { requireAdmin } from "@/server/session";
import { getBudgetTracker } from "@/server/intelligence/llm/budget";
import { describeLlmConfig, getLlmConfig } from "@/server/intelligence/llm/config";
import { EXTRACTION_VERSION } from "@/server/intelligence/extract";
import { getLlmProvider } from "@/server/intelligence/llm/provider";
import { createIntelligenceStore } from "@/server/intelligence/store";

export const dynamic = "force-dynamic";

/**
 * Extraction coverage, versions, review queue and LLM provider status.
 *
 * The provider block never contains the API key — only whether one is
 * present, and what the day's spend looks like.
 */
export async function GET() {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const store = await createIntelligenceStore();
  const config = getLlmConfig();

  const [stats, reviewQueue, budget] = await Promise.all([
    store.stats(),
    store.listReviewQueue(25),
    getBudgetTracker().then((t) => t.status()),
  ]);

  const provider = getLlmProvider();

  return NextResponse.json({
    currentExtractionVersion: EXTRACTION_VERSION,

    llm: {
      ...describeLlmConfig(config),
      /** Whether the provider would actually answer right now. */
      operational: provider.available && !budget.exhausted,
      budget,
      /**
       * Why the model is not being called, when it is not. Null means it is
       * available.
       */
      inactiveReason: provider.available
        ? budget.exhausted
          ? "Daily free-tier budget spent — rules-only extraction continues"
          : budget.rateLimitedUntil
            ? `Rate limited until ${budget.rateLimitedUntil}`
            : null
        : config.provider === "rules-only"
          ? "Running rules-only by configuration"
          : config.errors[0] ?? "Provider not configured",
    },

    stats,
    reviewQueue,
    staleCount: stats.stale,

    note: provider.available
      ? null
      : "Rules-based extraction is running alone. That reduces coverage on ambiguous descriptions but never blocks ingestion.",
  });
}
