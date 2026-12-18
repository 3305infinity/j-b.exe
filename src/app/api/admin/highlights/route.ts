import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { scoreInputsFor } from "@/server/highlights/gather";
import { statedPrize } from "@/server/highlights/prize";
import { scoreListing } from "@/server/highlights/score";
import { invalidateHighlights } from "@/server/highlights/sections";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireAdmin } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * Reviewing and overriding what the scorer decided.
 *
 * ## Why automated and manual stay separate
 *
 * The computed `score`, `labels` and `reasons` are never overwritten by an
 * administrator's decision — that lives in the `manual*` columns beside
 * them. Two things follow, both of which are the point:
 *
 *   1. You can always see what the scorer thought *and* what the human
 *      decided, so a bad automated rule is still visible after somebody has
 *      papered over its output on one listing.
 *   2. The scorer keeps running underneath an override. When the underlying
 *      listing changes, the computed side updates; the override stays until
 *      somebody removes it.
 *
 * Ordinary users cannot reach any of this. Organiser recognition and prize
 * pools are derived from evidence or set by an administrator — a vote never
 * touches either, which is what stops the community voting a listing into
 * "Recognized Organizer".
 */

/** GET: the candidates, with the evidence behind each score. */
export async function GET(request: Request) {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 40)));

  const db = getPrisma();
  const now = new Date();

  const candidates = await db.opportunity.findMany({
    where: {
      publication: "PUBLISHED",
      lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] },
    },
    select: { id: true },
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  const ids = candidates.map((c) => c.id);
  const inputs = await scoreInputsFor(ids, db, now);

  const overrides = await db.opportunityHighlight.findMany({
    where: { opportunityId: { in: ids } },
  });
  const overrideBy = new Map(overrides.map((o) => [o.opportunityId, o]));

  const engagement = await db.opportunityEngagement.findMany({
    where: { opportunityId: { in: ids } },
    select: {
      opportunityId: true,
      views: true,
      upvotes: true,
      downvotes: true,
      applyClicks: true,
      confirmedApplications: true,
    },
  });
  const engagementBy = new Map(engagement.map((e) => [e.opportunityId, e]));

  const rows = inputs
    .map((input) => {
      const result = scoreListing(input, now);
      if (!result) return null;
      const override = overrideBy.get(input.id) ?? null;
      const prize = statedPrize(input.descriptionText);
      const e = engagementBy.get(input.id);

      return {
        opportunityId: input.id,
        title: input.title,
        company: input.companyName,
        type: input.type,

        /* What the scorer concluded, and why. */
        computed: {
          strategy: result.strategy,
          score: result.score,
          labels: result.labels,
          reasons: result.reasons,
          excluded: result.excluded,
        },

        /* The classification an administrator may want to correct. */
        recognition: {
          tier: input.recognition.tier,
          distinctSources: input.recognition.distinctSources,
          liveListings: input.recognition.liveListings,
          daysPresent: Math.round(input.recognition.daysPresent),
          curated: input.recognition.curated,
          evidence: input.recognition.evidence,
        },

        /* Shown verbatim, so a wrong read is visible as a wrong read. */
        statedPrize: prize,

        /* Engagement, for spotting manipulation. */
        engagement: e
          ? {
              views: e.views,
              up: e.upvotes,
              down: e.downvotes,
              applyClicks: e.applyClicks,
              confirmedApplications: e.confirmedApplications,
              /*
               * Votes far above views is the signature of a brigade: you
               * cannot vote on something you never opened, so a ratio over
               * 1 means the votes did not come from readers.
               */
              voteToViewRatio: e.views > 0 ? (e.upvotes + e.downvotes) / e.views : null,
            }
          : null,

        override: override
          ? {
              manualScore: override.manualScore,
              manualFeatured: override.manualFeatured,
              suppressedLabels: override.suppressedLabels,
              note: override.manualNote,
              byUserId: override.manualByUserId,
              at: override.manualAt?.toISOString() ?? null,
            }
          : null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.computed.score - a.computed.score);

  return NextResponse.json({ candidates: rows });
}

/** PATCH: set or clear an override on one listing. */
export async function PATCH(request: Request) {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:write", guard.user.id);
  if (limited) return limited;

  const body = (await request.json().catch(() => ({}))) as {
    opportunityId?: string;
    manualScore?: number | null;
    manualFeatured?: boolean | null;
    suppressedLabels?: string[];
    note?: string;
  };

  const opportunityId = String(body.opportunityId ?? "");
  if (!opportunityId) {
    return NextResponse.json({ error: "opportunityId is required" }, { status: 400 });
  }

  if (
    body.manualScore !== undefined &&
    body.manualScore !== null &&
    (typeof body.manualScore !== "number" || body.manualScore < 0 || body.manualScore > 100)
  ) {
    return NextResponse.json(
      { error: "manualScore must be null or a number between 0 and 100" },
      { status: 400 },
    );
  }

  const db = getPrisma();
  const exists = await db.opportunity.findUnique({
    where: { id: opportunityId },
    select: { id: true, type: true },
  });
  if (!exists) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const patch = {
    ...(body.manualScore !== undefined && { manualScore: body.manualScore }),
    ...(body.manualFeatured !== undefined && { manualFeatured: body.manualFeatured }),
    ...(body.suppressedLabels !== undefined && {
      suppressedLabels: body.suppressedLabels.slice(0, 20).map((l) => String(l).slice(0, 40)),
    }),
    ...(body.note !== undefined && { manualNote: String(body.note).slice(0, 500) }),
    manualByUserId: guard.user.id,
    manualAt: new Date(),
  };

  const saved = await db.opportunityHighlight.upsert({
    where: { opportunityId },
    create: {
      opportunityId,
      // Recorded so the row says which strategy it belongs to even before
      // the scorer has written to it.
      strategy: ["HACKATHON", "BUILDATHON", "COMPETITION"].includes(exists.type)
        ? "hackathon"
        : "internship",
      ...patch,
    },
    update: patch,
  });

  invalidateHighlights();

  return NextResponse.json({
    opportunityId: saved.opportunityId,
    manualScore: saved.manualScore,
    manualFeatured: saved.manualFeatured,
    suppressedLabels: saved.suppressedLabels,
    note: saved.manualNote,
    at: saved.manualAt?.toISOString() ?? null,
  });
}
