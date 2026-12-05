import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { OpportunityDetailView } from "@/components/explore/opportunity-detail";
import type { JobDetail } from "@/lib/api";
import { createCatalog } from "@/server/catalog";
import { toDetail } from "@/server/catalog/detail";

type Params = Promise<{ id: string }>;

/** Listings change constantly, so this route is never prerendered. */
export const dynamic = "force-dynamic";

/**
 * Reads the catalog directly rather than fetching its own API route.
 * Both use `toDetail`, so the page and `/api/opportunities/[id]` return the
 * same record, without the cost of a server calling itself over HTTP.
 */
async function load(id: string): Promise<JobDetail | null> {
  const catalog = await createCatalog();
  const job = (await catalog.getById(id)) ?? (await catalog.getBySlug(id));
  if (!job) return null;

  const similar = await catalog.getSimilar(job.id, 3);
  return toDetail(job, similar) as unknown as JobDetail;
}

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { id } = await params;
  const job = await load(id);
  if (!job) return { title: "Opportunity not found — J*B Finder" };

  const source = job.sources[0]?.sourceId;

  return {
    title: `${job.title} at ${job.company.name} — J*B Finder`,
    // Built from real fields only. No invented summary.
    description: [
      job.title,
      `at ${job.company.name}`,
      job.location ? `· ${job.location}` : null,
      source ? `· via ${source}` : null,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/**
 * Listings come from ingestion and change constantly, so this route is
 * dynamic rather than prerendered.
 *
 * It deliberately does NOT wrap the lookup in Suspense: streaming a shell
 * first would flush a 200 before `notFound()` runs, turning a missing listing
 * into a soft 404 that search engines index as a real page.
 */
export default async function OpportunityPage({ params }: { params: Params }) {
  const { id } = await params;
  const job = await load(id);

  if (!job) notFound();

  return <OpportunityDetailView job={job} />;
}
