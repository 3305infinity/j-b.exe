import { NextResponse } from "next/server";

import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireAdmin } from "@/server/session";
import { BlockedAddressError, assertFetchableUrl } from "@/server/net/ip-rules";
import { createStore } from "@/server/ingestion/store";
import { discoverOne } from "@/server/workers/ingestion-worker";
import { describeOutcome } from "@/server/ingestion/discovery/describe-outcome";
import type { OutcomeDescription } from "@/server/ingestion/discovery/describe-outcome";
import type { DiscoveryOutcome } from "@/server/ingestion/discovery/ats-detect";

export const dynamic = "force-dynamic";

/**
 * What the admin console renders for one detection request.
 *
 * `status` is the outcome's own, carried through rather than flattened, so
 * the console can tell "this URL is an opportunity page" from "this careers
 * page could not be read" from "this page has no ATS on it". `detected` is
 * true only for a real board, and is what gates every write below.
 */
interface DiscoverResponse extends OutcomeDescription {
  requestedUrl: string;
  checkedAt: string;
  status: DiscoveryOutcome["status"];
  detected: boolean;
  /** Whether this request wrote a lead. False for every non-detection. */
  recorded: boolean;
}

/**
 * Classify one URL, and record a lead only when a real board answered.
 *
 * Nothing on any other path writes. A failed, unreachable, unsupported or
 * third-party URL cannot create a `DiscoveredCompany`, cannot register a
 * `SourceBoard`, cannot enable a connector, and never touches source
 * health — promotion to a real board is a separate, separately guarded
 * step that an operator takes afterwards.
 */
export async function POST(request: Request) {
  // Administrators only. Before this, every handler under /api/admin
  // answered any caller on the internet.
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:discover", guard.user.id);
  if (limited) return limited;

  const body = await request.json().catch(() => ({}));
  const careersUrl = typeof body.careersUrl === "string" ? body.careersUrl.trim() : "";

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
            : careersUrl
              ? `"${careersUrl}" is not a public http(s) URL.`
              : "A careers page URL is required.",
      },
      { status: 400 },
    );
  }

  const checkedAt = new Date().toISOString();

  let outcome: DiscoveryOutcome;
  try {
    outcome = await discoverOne(careersUrl);
  } catch (error) {
    if (error instanceof BlockedAddressError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }

  /*
   * The only write in this handler, and it is reached only by a board that
   * was both identified and confirmed to answer. An identified-but-
   * unverified board is reported to the operator and filed nowhere: the
   * lead table is what promotion reads from, and a guess that failed its
   * own probe has no business sitting in it.
   */
  let recorded = false;
  if (outcome.status === "detected" && outcome.detection.verified) {
    const d = outcome.detection;
    const store = await createStore();
    await store.recordDiscoveredCompany({
      name: d.boardIdentifier,
      careersUrl,
      detectedAts: d.sourceId,
      detectedBoardId: d.boardIdentifier,
      confidence: d.confidence,
      discoveredVia: "manual",
      evidence: d.evidence,
    });
    recorded = true;
  }

  const response: DiscoverResponse = {
    requestedUrl: careersUrl,
    checkedAt,
    status: outcome.status,
    detected: outcome.status === "detected",
    recorded,
    ...describeOutcome(outcome),
  };

  return NextResponse.json(response);
}
