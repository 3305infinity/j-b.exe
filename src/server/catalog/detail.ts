import { toCard } from "@/server/catalog/card";
import { freshnessOf } from "@/server/catalog/freshness";
import type { CatalogJob } from "@/server/catalog/types";

/**
 * The full job-detail projection.
 *
 * Shared by `/api/opportunities/[id]` and the server-rendered detail page, so
 * both show exactly the same record — a page that quietly differed from its
 * own API would be impossible to debug and easy to mistrust.
 *
 * `intelligence` is passed through whole, evidence included. The detail page
 * is the one place with room to show where a value came from, so nothing is
 * flattened or stripped here.
 */
export function toDetail(job: CatalogJob, similar: CatalogJob[] = []) {
  return {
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

    /** Exactly as the source stated it. */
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
    /** Four dates plus a plain-language verdict on how current this is. */
    freshness: freshnessOf(job),

    /** Every source that reported this job, with its own external id. */
    sources: job.sources,

    intelligenceStatus: job.intelligenceStatus,
    intelligence: job.intelligence,

    similar: similar.map(toCard),
  };
}
