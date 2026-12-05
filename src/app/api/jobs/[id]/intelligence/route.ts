import { NextResponse } from "next/server";

import { createIntelligenceStore } from "@/server/intelligence/store";

export const dynamic = "force-dynamic";

/**
 * Full intelligence for one listing, including the evidence behind every
 * field. `?evidence=false` returns values only, for clients that just want
 * the data.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const withEvidence =
    new URL(request.url).searchParams.get("evidence") !== "false";

  const store = await createIntelligenceStore();
  const intel = await store.get(id);

  if (!intel) {
    return NextResponse.json(
      {
        error: "No intelligence for this opportunity",
        hint: "It may not have been extracted yet. POST /api/admin/extraction/reprocess to queue it.",
      },
      { status: 404 },
    );
  }

  if (withEvidence) return NextResponse.json(intel);

  // Values only — the evidence wrappers flattened away.
  const flatten = <T>(f: { value: T | null }) => f.value;

  return NextResponse.json({
    opportunityId: intel.opportunityId,
    status: intel.status,
    extractionVersion: intel.extractionVersion,
    requiredSkills: intel.requiredSkills.map((s) => s.name),
    preferredSkills: intel.preferredSkills.map((s) => s.name),
    inferredSkills: intel.inferredSkills.map((s) => s.name),
    responsibilities: flatten(intel.responsibilities),
    qualifications: flatten(intel.qualifications),
    requiredDocuments: flatten(intel.requiredDocuments),
    eligibility: {
      gradBatches: flatten(intel.eligibility.gradBatches),
      minCgpa: flatten(intel.eligibility.minCgpa),
      maxBacklogs: flatten(intel.eligibility.maxBacklogs),
      degrees: flatten(intel.eligibility.degrees),
      branches: flatten(intel.eligibility.branches),
      minExperienceYears: flatten(intel.eligibility.minExperienceYears),
    },
    employmentType: flatten(intel.employmentType),
    workMode: flatten(intel.workMode),
    durationMonths: flatten(intel.durationMonths),
    deadline: flatten(intel.deadline),
    compensation: intel.compensation,
    applicationUrl: intel.applicationUrl,
    unknownFields: intel.unknownFields,
    overallConfidence: intel.overallConfidence,
  });
}
