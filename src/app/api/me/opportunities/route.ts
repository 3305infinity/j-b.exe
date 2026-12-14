import { NextResponse } from "next/server";

import { toCard } from "@/server/catalog/card";
import { getPrisma } from "@/server/db";
import {
  BUCKET_BECAUSE,
  BUCKET_LABELS,
  buildMyOpportunities,
  type Bucket,
} from "@/server/recommendations/my-opportunities";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * My Opportunities.
 *
 * One list. Every opportunity appears exactly once, carrying the bucket it
 * was assigned to and the facts that put it there — see
 * `server/recommendations/my-opportunities` for why it is not one rail per
 * bucket.
 *
 * Scoped entirely by the session id. Nothing the client sends selects a
 * user, so there is no path here that reads another person's shortlist.
 */

export async function GET(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const params = new URL(request.url).searchParams;
  const only = params.get("bucket") as Bucket | null;

  const result = await buildMyOpportunities(guard.user.id);

  const items = result.items
    .filter((item) => !only || item.bucket === only)
    .map((item) => ({
      ...toCard(item.job),
      bucket: item.bucket,
      bucketLabel: BUCKET_LABELS[item.bucket],
      /** Facts that lined up. Never a score — see the engine's header. */
      reasons: item.reasons.map((r) => r.label),
      /*
       * Named `match`, not `eligibility`. A card already carries an
       * `eligibility` field holding what the *employer* stated — batches,
       * CGPA, degrees. This is our verdict about this user against those
       * requirements. Collapsing the two names is how an inference starts
       * being read as something the employer said.
       */
      match: item.eligibility
        ? {
            verdict: item.eligibility.verdict,
            summary: item.eligibility.summary,
            blockers: item.eligibility.blockers.map((b) => b.reason),
            unknowns: item.eligibility.unknowns.map((u) => u.reason),
            missingProfileFields: item.eligibility.missingProfileFields,
          }
        : null,
      stage: item.stage,
      saved: item.saved,
      viewedAt: item.viewedAt,
      isNew: item.isNew,
    }));

  return NextResponse.json({
    items,
    total: items.length,
    counts: result.counts,
    buckets: Object.entries(BUCKET_LABELS).map(([id, label]) => ({
      id,
      label,
      because: BUCKET_BECAUSE[id as Bucket],
      count: result.counts[id as Bucket] ?? 0,
    })),
    /**
     * Listings withheld because the user fails a requirement the employer
     * stated. Surfaced as a count with reasons rather than hidden: "we did
     * not show you 4 things, and here is the rule each one failed" is
     * information; silently dropping them is not.
     */
    excluded: result.excluded,
    dismissedCount: result.dismissedCount,
    profileIsEmpty: result.profileIsEmpty,
  });
}

/**
 * Dismissed listings, on their own.
 *
 * A separate verb rather than a bucket, because the whole point of
 * "not interested" is that it leaves the list. It stays reversible.
 */
export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
  };

  if (body.action !== "list-dismissed") {
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }

  const rows = await getPrisma().dismissedOpportunity.findMany({
    where: { userId: guard.user.id },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      reason: true,
      createdAt: true,
      opportunity: {
        select: {
          id: true,
          slug: true,
          title: true,
          company: { select: { name: true } },
        },
      },
    },
  });

  return NextResponse.json({
    items: rows.map((row) => ({
      id: row.opportunity.id,
      slug: row.opportunity.slug,
      title: row.opportunity.title,
      company: row.opportunity.company.name,
      reason: row.reason,
      dismissedAt: row.createdAt.toISOString(),
    })),
    total: rows.length,
  });
}
