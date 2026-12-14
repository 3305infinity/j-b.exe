import { NextResponse } from "next/server";

import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireAdmin } from "@/server/session";
import { BlockedAddressError, assertFetchableUrl } from "@/server/net/ip-rules";
import { createStore } from "@/server/ingestion/store";
import { discoverOne } from "@/server/workers/ingestion-worker";

export const dynamic = "force-dynamic";

/** Detects which ATS a careers page uses, and records it as a lead. */
export async function POST(request: Request) {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:discover", guard.user.id);
  if (limited) return limited;

  const body = await request.json().catch(() => ({}));
  const careersUrl = typeof body.careersUrl === "string" ? body.careersUrl : "";

  /*
   * `startsWith("http")` was the whole check, which accepted `httpfoo://`,
   * `http://localhost:6379`, and `http://169.254.169.254/latest/meta-data/`.
   * Being behind an admin guard narrows who can aim it; it does not stop
   * the request from going somewhere a request should never go.
   *
   * Two gates now: this one rejects the URL's shape before any DNS
   * happens, and `discoverOne` fetches through a client that validates the
   * resolved address at connect time — which is the one that survives a
   * hostname resolving to 127.0.0.1.
   */
  try {
    assertFetchableUrl(careersUrl);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof BlockedAddressError
            ? error.message
            : "careersUrl must be a public http(s) URL",
      },
      { status: 400 },
    );
  }

  let detection;
  try {
    detection = await discoverOne(careersUrl);
  } catch (error) {
    if (error instanceof BlockedAddressError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }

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
