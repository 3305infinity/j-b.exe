import { freshnessOf } from "@/server/catalog/freshness";
import type { CatalogJob } from "@/server/catalog/types";

/**
 * The card projection — what a list item needs, and nothing more.
 *
 * Shared by `/api/opportunities`, `/api/saved` and the "similar roles" block
 * on a detail page, so every list in the product shows the same fields with
 * the same honesty rules. In particular:
 *
 *  - `compensation.kind` keeps "undisclosed" and "unpaid" distinct.
 *  - `requiredSkills` holds only what the employer asked for; inferred skills
 *    never appear in a list, because a list has no room to label them.
 *  - Nulls in `eligibility` stay null. Nothing is defaulted to zero.
 *  - `freshness` states how recently the listing was confirmed, so a card
 *    can never present a three-week-old posting as current.
 */
export function toCard(job: CatalogJob) {
  const intel = job.intelligence;

  return {
    id: job.id,
    slug: job.slug,
    title: job.title,
    company: job.companyName,
    companySlug: job.companySlug,
    companyMark: job.companyMark,

    type: job.type,
    roleCategory: job.roleCategory,
    location: job.location,
    /**
     * The country we resolved, which is not the same thing as `location`.
     *
     * `location` is the employer's own wording — "Bengaluru, in",
     * "Ho Chi Minh city, vn", "Hybrid" — and it is kept verbatim. The
     * resolved country is what every country filter and the India-first
     * ordering actually run on, so a card that showed only the raw text
     * left the reader unable to see which bucket a listing was in. Null
     * when it could not be resolved, never guessed.
     */
    country: job.country,
    mode: job.mode,

    compensation: intel
      ? {
          kind: intel.compensation.kind,
          raw: intel.compensation.rawText,
          currency: intel.compensation.currency,
          period: intel.compensation.period,
          min: intel.compensation.min,
          max: intel.compensation.max,
          monthlyInrMin: intel.compensation.monthlyInrMin,
          monthlyInrMax: intel.compensation.monthlyInrMax,
          isApproximate: intel.compensation.isApproximate,
        }
      : {
          // No extraction yet. The source's own salary fields are passed
          // through, but the kind stays "undisclosed" — not knowing is not
          // the same as knowing the role is unpaid.
          kind: "undisclosed" as const,
          raw: job.salaryRaw,
          currency: job.salaryCurrency,
          period: job.salaryPeriod,
          min: job.salaryMin,
          max: job.salaryMax,
          monthlyInrMin: null,
          monthlyInrMax: null,
          isApproximate: false,
        },

    postedAt: job.postedAt,
    deadline: job.deadline,
    lastVerifiedAt: job.lastVerifiedAt,
    lifecycle: job.lifecycle,
    freshness: freshnessOf(job),

    requiredSkills: intel?.requiredSkills.map((s) => s.name) ?? [],
    preferredSkills: intel?.preferredSkills.map((s) => s.name) ?? [],

    eligibility: intel
      ? {
          gradBatches: intel.eligibility.gradBatches.value,
          minCgpa: intel.eligibility.minCgpa.value,
          maxBacklogs: intel.eligibility.maxBacklogs.value,
          degrees: intel.eligibility.degrees.value,
          branches: intel.eligibility.branches.value,
          minExperienceYears: intel.eligibility.minExperienceYears.value,
        }
      : null,

    experienceLevel: job.experienceLevel,
    applicationUrl: job.applicationUrl,

    /**
     * Whether that link still works. Checked in the background, never on
     * render — the UI reads this verdict and makes no request of its own.
     */
    link: {
      status: job.linkStatus,
      checkedAt: job.linkCheckedAt,
      note: job.linkNote,
    },
    sources: job.sources.map((s) => s.sourceId),
    intelligenceStatus: job.intelligenceStatus,
  };
}
