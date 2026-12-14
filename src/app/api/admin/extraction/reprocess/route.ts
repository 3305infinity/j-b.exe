import { NextResponse } from "next/server";

import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireAdmin } from "@/server/session";
import { createCatalog } from "@/server/catalog";
import { EXTRACTION_VERSION } from "@/server/intelligence/extract";
import { extractByIds } from "@/server/pipeline/orchestrator";
import { QUEUE_NAMES, enqueue, isQueueEnabled } from "@/server/queue";

export const dynamic = "force-dynamic";

const MAX_INLINE = 50;

/**
 * Re-runs extraction.
 *
 * Body:
 *   { "opportunityIds": ["..."] }  specific listings
 *   { "staleOnly": true }          anything below the current version
 *   { "force": true }              ignore the unchanged-description skip
 *
 * Prefers the queue when Redis is configured so a large reprocess does not
 * block the request; falls back to running inline, capped, otherwise.
 */
export async function POST(request: Request) {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet — and this one spends model
  // credits per call, so an open one was a bill as well as a hole.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:reprocess", guard.user.id);
  if (limited) return limited;

  const body = (await request.json().catch(() => ({}))) as {
    opportunityIds?: string[];
    staleOnly?: boolean;
    force?: boolean;
    rulesOnly?: boolean;
  };

  const catalog = await createCatalog();

  let ids: string[];

  if (body.opportunityIds?.length) {
    ids = body.opportunityIds;
  } else if (body.staleOnly) {
    ids = await catalog.findNeedingExtraction(EXTRACTION_VERSION, 500);
  } else {
    const page = await catalog.search({ limit: 1000 });
    ids = page.items.map((j) => j.id);
  }

  if (ids.length === 0) {
    return NextResponse.json({
      queued: false,
      processed: 0,
      message: body.staleOnly
        ? "Nothing is below the current extraction version."
        : "The catalog is empty; there is nothing to extract.",
    });
  }

  if (isQueueEnabled()) {
    await enqueue(QUEUE_NAMES.intelligence, {
      opportunityIds: ids,
      force: body.force ?? false,
    });
    return NextResponse.json({
      queued: true,
      count: ids.length,
      extractionVersion: EXTRACTION_VERSION,
    });
  }

  // Inline path is capped so a reprocess of a large catalog cannot hang the
  // request; the remainder is reported rather than silently dropped.
  const batch = ids.slice(0, MAX_INLINE);
  const result = await extractByIds(batch, {
    catalog,
    force: body.force ?? false,
    rulesOnly: body.rulesOnly ?? false,
  });

  return NextResponse.json({
    queued: false,
    extractionVersion: EXTRACTION_VERSION,
    requested: ids.length,
    processed: result.processed,
    extracted: result.extracted,
    skipped: result.skipped,
    failed: result.failed,
    queuedForReview: result.queuedForReview,
    remaining: Math.max(0, ids.length - batch.length),
    note:
      ids.length > MAX_INLINE
        ? `Only the first ${MAX_INLINE} were processed inline. Configure REDIS_URL to reprocess the rest on a worker.`
        : null,
  });
}
