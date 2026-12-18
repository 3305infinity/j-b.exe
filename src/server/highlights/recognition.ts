import type { RecognitionSignal, RecognitionTier } from "@/server/highlights/types";

/**
 * How well corroborated an organisation is, from evidence we already hold.
 *
 * ## The problem this is solving, and the one it refuses to solve
 *
 * The brief asks for "recognized companies" and "organizer recognition", and
 * warns in the same breath not to invent reputation or treat every startup
 * as renowned. Those pull in opposite directions unless you are careful
 * about what the word means, because this product has no prestige data: no
 * funding database, no brand list, no external API, and a hardcoded list of
 * "good companies" would be exactly the invented reputation the brief
 * forbids — as well as unmaintainable and quietly biased towards whoever
 * wrote it.
 *
 * So recognition here means **corroboration**, and nothing else. The
 * question answered is "how much independent evidence do we hold that this
 * organisation is a real, operating one that hires?" — which our own
 * catalogue genuinely can answer:
 *
 *   - **Independent sources.** A company carried by Greenhouse *and*
 *     SmartRecruiters *and* a curated list has been seen by three pipelines
 *     that know nothing about each other. One source could be a mistake;
 *     three agreeing is evidence.
 *   - **Sustained presence.** An organisation that has been posting for
 *     months is operating. A single listing that appeared yesterday is not
 *     yet anything.
 *   - **Catalogue footprint.** Many concurrent openings means a real hiring
 *     operation rather than a shell.
 *   - **Its own domain.** A confirmed website is a weak signal, but it is a
 *     fact about them rather than an opinion about them.
 *   - **Human curation.** Being on a maintained, human-reviewed list — the
 *     SimplifyJobs feeds are reviewed by their maintainers — is somebody
 *     else's editorial judgement, which we can cite without having formed
 *     it ourselves.
 *
 * ## What this deliberately does NOT do
 *
 * It does not rank Google above a Series A startup, because we hold no
 * evidence that would justify it. Both can reach `corroborated`; neither can
 * reach anything higher, because there is nothing higher to reach. The
 * resulting label is "Recognized Organizer", which claims corroboration, and
 * not "Top Company", which would claim prestige we cannot support.
 */

/** Thresholds, in one place so they can be tuned without hunting. */
export const RECOGNITION_CONFIG = {
  /** Distinct sources at or above which an organisation is corroborated. */
  corroboratingSources: 2,
  /** Live listings that alone demonstrate a real hiring operation. */
  establishedListings: 5,
  /** Days of continuous presence that alone demonstrate the same. */
  establishedDays: 30,
} as const;

export interface RecognitionFacts {
  distinctSources: number;
  liveListings: number;
  daysPresent: number;
  hasOwnDomain: boolean;
  curated: boolean;
}

/**
 * Grade an organisation from its facts.
 *
 * Pure, so every boundary in the table above is testable with a literal.
 */
export function recognitionFrom(facts: RecognitionFacts): RecognitionSignal {
  const evidence: string[] = [];

  if (facts.distinctSources >= RECOGNITION_CONFIG.corroboratingSources) {
    evidence.push(
      `Carried by ${facts.distinctSources} independent sources, which agree this organisation is hiring.`,
    );
  }
  if (facts.curated) {
    evidence.push("Present on a human-maintained, reviewed opportunity list.");
  }
  if (facts.liveListings >= RECOGNITION_CONFIG.establishedListings) {
    evidence.push(`${facts.liveListings} live listings in the catalogue.`);
  }
  if (facts.daysPresent >= RECOGNITION_CONFIG.establishedDays) {
    evidence.push(`Posting continuously for ${Math.round(facts.daysPresent)} days.`);
  }
  if (facts.hasOwnDomain) {
    evidence.push("States a website or domain of its own.");
  }

  const tier: RecognitionTier =
    facts.distinctSources >= RECOGNITION_CONFIG.corroboratingSources || facts.curated
      ? "corroborated"
      : facts.liveListings >= RECOGNITION_CONFIG.establishedListings ||
          facts.daysPresent >= RECOGNITION_CONFIG.establishedDays
        ? "established"
        : "unverified";

  if (evidence.length === 0) {
    evidence.push(
      "Nothing beyond a single recent listing, so the organisation is present but not corroborated.",
    );
  }

  return {
    tier,
    distinctSources: facts.distinctSources,
    liveListings: facts.liveListings,
    daysPresent: facts.daysPresent,
    hasOwnDomain: facts.hasOwnDomain,
    curated: facts.curated,
    evidence,
  };
}

/** An organisation with nothing known about it. The safe default. */
export const UNKNOWN_RECOGNITION: RecognitionSignal = recognitionFrom({
  distinctSources: 0,
  liveListings: 0,
  daysPresent: 0,
  hasOwnDomain: false,
  curated: false,
});
