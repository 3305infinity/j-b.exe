import { NextResponse } from "next/server";

import { EXTRACTION_VERSION } from "@/server/intelligence/extract";
import { isLlmConfigured } from "@/server/intelligence/llm/provider";
import { createIntelligenceStore } from "@/server/intelligence/store";

export const dynamic = "force-dynamic";

/** Extraction coverage, versions, review queue and LLM availability. */
export async function GET() {
  const store = await createIntelligenceStore();

  const [stats, reviewQueue] = await Promise.all([
    store.stats(),
    store.listReviewQueue(25),
  ]);

  return NextResponse.json({
    currentExtractionVersion: EXTRACTION_VERSION,
    llmConfigured: isLlmConfigured(),
    stats,
    reviewQueue,
    staleCount: stats.stale,
    note: isLlmConfigured()
      ? null
      : "No LLM provider configured. Rules-based extraction is running alone, which reduces coverage but never blocks ingestion.",
  });
}
