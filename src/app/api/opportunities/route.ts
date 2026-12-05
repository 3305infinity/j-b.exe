import { NextResponse } from "next/server";

import { createCatalog } from "@/server/catalog";
import type { CatalogLifecycle } from "@/server/catalog/types";

export const dynamic = "force-dynamic";

const MAX_LIMIT = 100;

/**
 * The product's job search.
 *
 * Reads the unified catalog, which is the same `Opportunity` rows ingestion
 * writes — so anything successfully ingested is visible here with no sync
 * step and no manual script.
 *
 *   ?q=engineer&type=FULL_TIME&mode=REMOTE
 *   ?skills=react,typescript   (requires extracted intelligence)
 *   ?extractedOnly=true
 *   ?limit=25&offset=0
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;

  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(params.get("limit") ?? 25) || 25),
  );
  const offset = Math.max(0, Number(params.get("offset") ?? 0) || 0);

  const list = (key: string) =>
    params.get(key)?.split(",").map((v) => v.trim()).filter(Boolean);

  const catalog = await createCatalog();

  const page = await catalog.search({
    limit,
    offset,
    q: params.get("q") ?? undefined,
    types: list("type"),
    modes: list("mode"),
    companySlug: params.get("company") ?? undefined,
    requiredSkillIds: list("skills"),
    lifecycles: list("lifecycle") as CatalogLifecycle[] | undefined,
    extractedOnly: params.get("extractedOnly") === "true",
    sort: (params.get("sort") as "recent" | "deadline" | "title") ?? undefined,
  });

  return NextResponse.json({
    pagination: {
      limit: page.limit,
      offset: page.offset,
      total: page.total,
      hasMore: page.hasMore,
    },
    items: page.items.map((job) => ({
      id: job.id,
      slug: job.slug,
      title: job.title,
      company: job.companyName,
      companyMark: job.companyMark,
      type: job.type,
      location: job.location,
      mode: job.mode,
      /** Exactly as the source stated. Never inferred. */
      salary: {
        min: job.salaryMin,
        max: job.salaryMax,
        currency: job.salaryCurrency,
        period: job.salaryPeriod,
        raw: job.salaryRaw,
      },
      deadline: job.deadline,
      postedAt: job.postedAt,
      /** The source's own URL. Never synthesised. */
      applicationUrl: job.applicationUrl,
      lifecycle: job.lifecycle,
      sourceCount: job.sources.length,
      sources: job.sources.map((s) => s.sourceId),
      intelligenceStatus: job.intelligenceStatus,
      requiredSkills:
        job.intelligence?.requiredSkills.map((s) => s.name) ?? null,
    })),
  });
}
