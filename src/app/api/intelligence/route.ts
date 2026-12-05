import { NextResponse } from "next/server";

import { createIntelligenceStore } from "@/server/intelligence/store";
import type { JobIntelligence } from "@/server/intelligence/types";

export const dynamic = "force-dynamic";

const MAX_LIMIT = 100;

/**
 * Paginated search over extracted intelligence.
 *
 *   ?limit=25&offset=0
 *   ?skills=react,typescript     (must have ALL as REQUIRED)
 *   ?minMonthlyInr=50000         (excludes listings with no disclosed figure)
 *   ?status=NEEDS_REVIEW
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;

  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(params.get("limit") ?? 25) || 25),
  );
  const offset = Math.max(0, Number(params.get("offset") ?? 0) || 0);

  const skills = params.get("skills")?.split(",").filter(Boolean);
  const minMonthlyInr = params.get("minMonthlyInr")
    ? Number(params.get("minMonthlyInr"))
    : undefined;
  const status = params.get("status") as JobIntelligence["status"] | null;

  const store = await createIntelligenceStore();
  const { items, total } = await store.list({
    limit,
    offset,
    requiredSkillIds: skills,
    minMonthlyInr:
      minMonthlyInr !== undefined && Number.isFinite(minMonthlyInr)
        ? minMonthlyInr
        : undefined,
    status: status ?? undefined,
  });

  return NextResponse.json({
    pagination: {
      limit,
      offset,
      total,
      hasMore: offset + items.length < total,
    },
    items: items.map((i) => ({
      opportunityId: i.opportunityId,
      status: i.status,
      requiredSkills: i.requiredSkills.map((s) => s.name),
      preferredSkills: i.preferredSkills.map((s) => s.name),
      compensation: {
        kind: i.compensation.kind,
        monthlyInrMin: i.compensation.monthlyInrMin,
        monthlyInrMax: i.compensation.monthlyInrMax,
        isApproximate: i.compensation.isApproximate,
      },
      eligibility: {
        gradBatches: i.eligibility.gradBatches.value,
        minCgpa: i.eligibility.minCgpa.value,
        maxBacklogs: i.eligibility.maxBacklogs.value,
      },
      deadline: i.deadline.value,
      overallConfidence: i.overallConfidence,
      unknownFields: i.unknownFields,
    })),
    note: "minMonthlyInr excludes listings with no disclosed figure, since an undisclosed salary cannot be shown to clear a floor.",
  });
}
