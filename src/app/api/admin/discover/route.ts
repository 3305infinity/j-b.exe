import { NextResponse } from "next/server";

import { createStore } from "@/server/ingestion/store";
import { discoverOne } from "@/server/workers/ingestion-worker";

export const dynamic = "force-dynamic";

/** Detects which ATS a careers page uses, and records it as a lead. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const careersUrl = typeof body.careersUrl === "string" ? body.careersUrl : "";

  if (!careersUrl.startsWith("http")) {
    return NextResponse.json(
      { error: "careersUrl must be an http(s) URL" },
      { status: 400 },
    );
  }

  const detection = await discoverOne(careersUrl);

  if (!detection) {
    return NextResponse.json({
      detected: false,
      message:
        "No ATS detected. The page may use an unsupported ATS, or render its board client-side.",
    });
  }

  if (detection.verified) {
    const store = await createStore();
    await store.recordDiscoveredCompany({
      name: detection.boardIdentifier,
      careersUrl,
      detectedAts: detection.sourceId,
      detectedBoardId: detection.boardIdentifier,
      confidence: detection.confidence,
      discoveredVia: "manual",
      evidence: detection.evidence,
    });
  }

  return NextResponse.json({ detected: true, detection });
}
