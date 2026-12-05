import { NextResponse } from "next/server";

import { createCatalog } from "@/server/catalog";
import { toDetail } from "@/server/catalog/detail";

export const dynamic = "force-dynamic";

/**
 * One job with its full intelligence.
 *
 * `id` accepts either the opportunity id or its slug.
 *
 * `intelligence` is null when extraction has not run yet. That is a normal
 * state — the job is in the catalog and the application link works either
 * way. Extraction is additive, never a gate on visibility.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const withSimilar =
    new URL(request.url).searchParams.get("similar") !== "false";

  const catalog = await createCatalog();

  const job = (await catalog.getById(id)) ?? (await catalog.getBySlug(id));

  if (!job) {
    return NextResponse.json(
      { error: "Opportunity not found", id },
      { status: 404 },
    );
  }

  const similar = withSimilar ? await catalog.getSimilar(job.id, 3) : [];

  return NextResponse.json(toDetail(job, similar));
}
