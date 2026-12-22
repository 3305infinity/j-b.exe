import { SOURCE_BLOCKERS } from "@/lib/sources/blockers";
import { SOURCE_META } from "@/lib/sources/catalog";
import type { DiscoveryOutcome, DiscoveryResult } from "./ats-detect";

/**
 * Turns one classification into the sentences an operator reads.
 *
 * Kept out of the route handler so it can be tested directly. The strings
 * are the feature: the bug this replaces was a single sentence — "No ATS
 * detected. The page may use an unsupported ATS, or render its board
 * client-side." — printed for four unrelated situations, one of which it
 * actively misdescribed.
 *
 * Two rules it keeps:
 *
 *  - A third-party opportunity page is never reported as a failed
 *    careers-page lookup. Nothing failed; the URL is a listing.
 *  - Nothing is invented. A platform's integration status comes from the
 *    source registry rather than being restated here, and no company name
 *    is read out of a URL slug.
 */
export interface OutcomeDescription {
  /** Short headline. */
  title: string;
  /** The actual reason, stated plainly. Never a generic failure sentence. */
  message: string;
  /** Present only when a board was identified. */
  detection?: DiscoveryResult;
  /** Present only for a third-party opportunity page. */
  platform?: {
    sourceId: string;
    label: string;
    /** Whether this platform is an integrated source in this repo. */
    integrated: boolean;
    /** Why it is not, from the source registry. Never restated here. */
    accessRequirement: string | null;
    blockerStatus: string | null;
    /** The URL's last path segment, verbatim. Not parsed into a name. */
    reference?: string;
  };
}

export function describeOutcome(outcome: DiscoveryOutcome): OutcomeDescription {
  switch (outcome.status) {
    case "detected": {
      const d = outcome.detection;
      return {
        title: `${d.sourceId} board "${d.boardIdentifier}"`,
        message:
          d.verified === true
            ? `The board answered with ${d.jobCount ?? 0} posting(s), so it exists and is readable.`
            : d.verified === false
              ? "The board was identified from the URL or page, but probing it did not confirm it answers. " +
                "It has not been recorded as a lead."
              : "The board was identified but not probed.",
        detection: d,
      };
    }

    case "opportunity_page": {
      const meta = SOURCE_META[outcome.sourceId];
      const blocker = SOURCE_BLOCKERS[outcome.sourceId];
      const integrated = meta ? meta.kind !== "PLACEHOLDER" : false;

      return {
        title: `Opportunity page on ${outcome.label}`,
        message:
          `This URL is ${outcome.what} on ${outcome.label}, not a company careers page. ` +
          `${outcome.label} publishes listings itself, so there is no applicant-tracking board behind ` +
          "this URL to detect — nothing failed here. " +
          (integrated
            ? `${outcome.label} is an integrated source; its listings arrive through its own connector, ` +
              "not through company discovery."
            : `${outcome.label} is not an integrated source${
                blocker ? ` (${blocker.status})` : ""
              }, so its listings are not ingested.`) +
          " The company running this opportunity was not identified: that would need the page itself " +
          "to be read, and no company name can be taken from the URL without guessing.",
        platform: {
          sourceId: outcome.sourceId,
          label: outcome.label,
          integrated,
          accessRequirement: meta?.accessRequirement ?? null,
          blockerStatus: blocker?.status ?? null,
          reference: outcome.reference,
        },
      };
    }

    case "unsupported_ats":
      return {
        title: `Recognised as ${outcome.ats}, not addressable`,
        message: outcome.detail,
      };

    case "unreachable":
      return {
        title: "The page could not be read",
        message:
          `${outcome.detail}. Nothing can be concluded about this URL — this is not the same as the ` +
          "page having no ATS. Check the URL is reachable from this machine and try again.",
      };

    case "no_ats":
      return { title: "No supported ATS on this page", message: outcome.detail };
  }
}
