import { NextResponse } from "next/server";

import { RATE_DATE } from "@/server/intelligence/compensation/currency";
import { createIntelligenceStore } from "@/server/intelligence/store";

export const dynamic = "force-dynamic";

/**
 * Compensation for one listing.
 *
 * The response separates what the employer said (`stated`) from what we
 * computed (`normalized`), because the normalised INR figure is an estimate
 * built on a static FX rate and must not be read as the employer's offer.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const store = await createIntelligenceStore();
  const intel = await store.get(id);

  if (!intel) {
    return NextResponse.json(
      { error: "No intelligence for this opportunity" },
      { status: 404 },
    );
  }

  const c = intel.compensation;

  return NextResponse.json({
    opportunityId: id,
    kind: c.kind,
    /** What the employer actually published. */
    stated: {
      rawText: c.rawText,
      currency: c.currency,
      period: c.period,
      min: c.min,
      max: c.max,
    },
    /** Our estimate, for comparison across listings only. */
    normalized: {
      monthlyInrMin: c.monthlyInrMin,
      monthlyInrMax: c.monthlyInrMax,
      isApproximate: c.isApproximate,
      conversionRate: c.conversionRate,
      conversionRateDate: c.conversionRateDate,
      currentRateTableDate: RATE_DATE,
      rateIsStale: c.conversionRateDate !== null && c.conversionRateDate !== RATE_DATE,
    },
    evidence: intel.compensationEvidence,
    disclaimer:
      c.kind === "undisclosed"
        ? "The employer did not disclose compensation. This is not the same as the role being unpaid."
        : c.isApproximate
          ? "Normalised figures are approximate: they apply a static exchange rate and period conversion. The stated figure is authoritative."
          : null,
  });
}
