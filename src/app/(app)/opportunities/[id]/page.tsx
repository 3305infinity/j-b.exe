import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { OpportunityDetailView } from "@/components/explore/opportunity-detail";
import { getOpportunity, getSimilar } from "@/lib/repository";

type Params = Promise<{ id: string }>;

/** Listings change constantly, so this route is never prerendered. */
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { id } = await params;
  const o = getOpportunity(id);
  if (!o) return { title: "Opportunity not found — Noddy" };

  return {
    title: `${o.title} at ${o.company} — Noddy`,
    description: o.summary || `${o.title} at ${o.company}, via ${o.source}.`,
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
  const opportunity = getOpportunity(id);

  if (!opportunity) notFound();

  return (
    <OpportunityDetailView
      opportunity={opportunity}
      similar={getSimilar(opportunity, 3)}
    />
  );
}
