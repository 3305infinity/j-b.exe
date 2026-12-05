import { NextResponse } from "next/server";

import {
  evaluateEligibility,
  type CandidateProfile,
} from "@/server/intelligence/eligibility/engine";
import { createIntelligenceStore } from "@/server/intelligence/store";

export const dynamic = "force-dynamic";

/** Coerces a JSON body into a profile, ignoring anything unexpected. */
function toProfile(body: unknown): CandidateProfile {
  const b = (body ?? {}) as Record<string, unknown>;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const str = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : null;

  return {
    gradYear: num(b.gradYear),
    cgpa: num(b.cgpa),
    backlogs: num(b.backlogs),
    degree: str(b.degree),
    branch: str(b.branch),
    experienceYears: num(b.experienceYears),
    skills: Array.isArray(b.skills)
      ? b.skills.filter((s): s is string => typeof s === "string")
      : [],
  };
}

/**
 * Evaluates a candidate against one listing.
 *
 * Returns a verdict plus the reason for every individual check, including
 * criteria that could not be evaluated. A missing profile field produces
 * INSUFFICIENT_INFO, never a pass.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));

  const store = await createIntelligenceStore();
  const intel = await store.get(id);

  if (!intel) {
    return NextResponse.json(
      { error: "No intelligence for this opportunity" },
      { status: 404 },
    );
  }

  const result = evaluateEligibility(intel, toProfile(body));

  return NextResponse.json({
    opportunityId: id,
    verdict: result.verdict,
    summary: result.summary,
    checks: result.checks,
    blockers: result.blockers,
    unknowns: result.unknowns,
    missingProfileFields: result.missingProfileFields,
    skillOverlap: result.skillOverlap,
    note: "Skill overlap is advisory and does not affect the verdict. Inferred skills are excluded from it entirely.",
  });
}
