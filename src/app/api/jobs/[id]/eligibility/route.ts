import { NextResponse } from "next/server";

import {
  evaluateEligibility,
  type CandidateProfile,
} from "@/server/intelligence/eligibility/engine";
import { createIntelligenceStore } from "@/server/intelligence/store";
import { getPrisma } from "@/server/db";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * Personalised eligibility for the signed-in user.
 *
 * The profile comes from the database, not the request — a client cannot ask
 * "am I eligible if I pretend to be a 2027 CSE graduate", and more usefully,
 * the answer the user sees is the answer their actual saved profile produces.
 *
 * The engine keeps two things apart that are easy to collapse:
 *
 *   a requirement the user FAILS      -> INELIGIBLE, with the blocker named
 *   a requirement we cannot CHECK     -> INSUFFICIENT_INFO, with the field named
 *
 * A job that says "2027 batch only" against a profile with no graduation year
 * is not a pass. It is unknown, and the response says which field to fill in.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const store = await createIntelligenceStore();
  const intel = await store.get(id);

  if (!intel) {
    // Not an error state: extraction simply has not run. The listing is
    // still in the catalog and still applyable.
    return NextResponse.json({
      opportunityId: id,
      verdict: "INSUFFICIENT_INFO",
      summary:
        "This listing has not been analysed yet, so its requirements are unknown.",
      checks: [],
      blockers: [],
      unknowns: [],
      missingProfileFields: [],
      skillOverlap: { matched: [], missingRequired: [], missingPreferred: [] },
      extracted: false,
    });
  }

  const user = await getPrisma().user.findUnique({
    where: { id: guard.user.id },
    select: {
      gradYear: true,
      cgpa: true,
      backlogs: true,
      degree: true,
      branch: true,
      skills: true,
    },
  });

  const result = evaluateEligibility(intel, {
    gradYear: user?.gradYear ?? null,
    cgpa: user?.cgpa ?? null,
    backlogs: user?.backlogs ?? null,
    degree: user?.degree ?? null,
    branch: user?.branch ?? null,
    // Not collected anywhere yet, so it stays unknown rather than being
    // guessed at from a graduation year.
    experienceYears: null,
    skills: user?.skills ?? [],
  });

  return NextResponse.json({
    opportunityId: id,
    verdict: result.verdict,
    summary: result.summary,
    checks: result.checks,
    blockers: result.blockers,
    unknowns: result.unknowns,
    missingProfileFields: result.missingProfileFields,
    skillOverlap: result.skillOverlap,
    extracted: true,
    note: "Skill overlap is advisory and does not affect the verdict. Inferred skills are excluded from it entirely.",
  });
}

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
