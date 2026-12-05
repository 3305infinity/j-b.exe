import { NextResponse } from "next/server";

import { createCatalog } from "@/server/catalog";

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

  return NextResponse.json({
    id: job.id,
    slug: job.slug,
    title: job.title,
    company: {
      id: job.companyId,
      name: job.companyName,
      slug: job.companySlug,
      mark: job.companyMark,
    },
    type: job.type,
    roleCategory: job.roleCategory,
    location: job.location,
    city: job.city,
    country: job.country,
    mode: job.mode,

    salary: {
      min: job.salaryMin,
      max: job.salaryMax,
      currency: job.salaryCurrency,
      period: job.salaryPeriod,
      raw: job.salaryRaw,
    },

    skills: job.skills,
    deadline: job.deadline,
    postedAt: job.postedAt,

    /** Preserved verbatim from the source. */
    description: {
      text: job.descriptionText,
      html: job.descriptionHtml,
    },

    /** The original link. Always the source's own. */
    applicationUrl: job.applicationUrl,

    lifecycle: job.lifecycle,
    lastSeenAt: job.lastSeenAt,
    lastVerifiedAt: job.lastVerifiedAt,

    /** Every source that reported this job, with its own external id. */
    sources: job.sources,

    intelligenceStatus: job.intelligenceStatus,
    intelligence: job.intelligence,

    similar: similar.map((s) => ({
      id: s.id,
      title: s.title,
      company: s.companyName,
      applicationUrl: s.applicationUrl,
    })),
  });
}
