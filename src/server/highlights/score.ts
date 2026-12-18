import { isHighPrize, statedPrize } from "@/server/highlights/prize";
import type {
  HighlightLabel,
  ScoreInput,
  ScoreReason,
  ScoreResult,
  Strategy,
} from "@/server/highlights/types";

/**
 * Scoring one listing for the featured sections.
 *
 * Two strategies, because the two things being ranked have almost no factors
 * in common: a hackathon is judged on its prize, its organiser and whether
 * registration is still open, a job on its employer, its compensation and
 * how completely it states what it wants. Forcing both through one weighted
 * sum means half the weights are zero for half the listings, and the score
 * stops meaning anything.
 *
 * ## Rules the scorers obey
 *
 * - **Nothing is invented.** Every factor reads a field that is either
 *   stated by the source or derived by a pipeline that records its
 *   evidence. A missing field scores zero; it never scores an assumed value.
 * - **Absence is not a penalty.** A hackathon that states no prize simply
 *   does not earn prize points. It is not pushed below one that does on any
 *   other axis.
 * - **Engagement is not here.** Votes and views do not feed these scores at
 *   all — see `trending.ts` for why that separation is deliberate.
 * - **Every point is explained.** A factor that fires appends a reason, and
 *   the reasons are stored, so any label on the site can be traced back.
 */

/**
 * Weights, in one object so the whole system is tunable without reading
 * code. They sum to 100 per strategy; `score` is therefore a percentage of
 * the best a listing could possibly do.
 */
export const SCORING = {
  hackathon: {
    recognizedOrganizer: 24,
    establishedOrganizer: 12,
    highPrize: 22,
    statedPrize: 10,
    registrationOpen: 16,
    freshness: 18,
    completeness: 10,
  },
  internship: {
    recognizedEmployer: 24,
    establishedEmployer: 12,
    statedCompensation: 18,
    freshness: 22,
    eligibilityClarity: 14,
    locationClarity: 12,
    validLink: 10,
  },
} as const;

/** How recent counts as "recently added", in days. */
export const RECENT_DAYS = 7;
/** A deadline inside this many days is closing soon. */
export const CLOSING_SOON_DAYS = 7;
/** Scores at or above this may be shown as Featured. */
export const FEATURED_THRESHOLD = 55;

/** Types each strategy is responsible for. */
export const HACKATHON_TYPES = ["HACKATHON", "BUILDATHON", "COMPETITION"];
export const INTERNSHIP_TYPES = ["INTERNSHIP", "FULL_TIME", "PART_TIME"];

export function strategyFor(type: string): Strategy | null {
  if (HACKATHON_TYPES.includes(type)) return "hackathon";
  if (INTERNSHIP_TYPES.includes(type)) return "internship";
  return null;
}

/**
 * Group a parsed prize amount for display in the evidence string.
 *
 * The locale is named explicitly. A bare `toLocaleString()` reads the host's
 * locale, which on this machine rendered a $120,000 prize as "1,20,000" —
 * the lakh grouping applied to a dollar figure, and a line that would read
 * differently on a different server. Rupee amounts keep Indian grouping
 * because that is how the sources and the readers write them.
 */
function groupDigits(amount: number, currency: string): string {
  return amount.toLocaleString(currency === "INR" ? "en-IN" : "en-US");
}

/** Days between two instants, never negative. */
function daysBetween(later: Date, earlier: Date): number {
  return Math.max(0, (later.getTime() - earlier.getTime()) / 86_400_000);
}

/**
 * Why this listing may not be highlighted at all.
 *
 * Checked before scoring, because a closed or expired listing must never
 * appear as an active highlight however well it would otherwise score —
 * that is the single most visible way a discovery page can lie.
 */
export function exclusionFor(input: ScoreInput, now: Date): string | null {
  if (input.publication !== "PUBLISHED") {
    return `Not published (${input.publication}).`;
  }
  if (!["NEW", "ACTIVE", "REOPENED"].includes(input.lifecycle)) {
    return `Lifecycle is ${input.lifecycle}, so it is not an open opportunity.`;
  }
  if (input.deadline && input.deadline.getTime() < now.getTime()) {
    return `Its stated deadline passed on ${input.deadline.toISOString().slice(0, 10)}.`;
  }
  if (input.linkStatus === "DEAD") {
    return "The application link is known to be dead.";
  }
  if (!input.applicationUrl || !/^https?:\/\//i.test(input.applicationUrl)) {
    return "No usable application URL.";
  }
  return null;
}

/**
 * Freshness, shared by both strategies.
 *
 * Measured from the employer's stated posting date when there is one and
 * from the day we catalogued it otherwise, because "recently added" is a
 * claim about the reader's experience: something we found yesterday is new
 * to them whether or not the employer posted it last month. Which of the
 * two was used is recorded in the evidence, so the claim is never ambiguous.
 */
function freshnessPoints(input: ScoreInput, now: Date, weight: number): ScoreReason | null {
  const basis = input.postedAt ?? input.createdAt;
  const which = input.postedAt ? "posted" : "added to the catalogue";
  const age = daysBetween(now, basis);

  // Full marks for the first week, decaying to nothing at eight weeks.
  const ratio = age <= RECENT_DAYS ? 1 : Math.max(0, 1 - (age - RECENT_DAYS) / 49);
  if (ratio <= 0) return null;

  return {
    factor: "freshness",
    points: Math.round(weight * ratio),
    evidence: `${which} ${Math.round(age)} day(s) ago.`,
  };
}

function recognitionPoints(
  input: ScoreInput,
  recognizedWeight: number,
  establishedWeight: number,
  noun: string,
): ScoreReason | null {
  const r = input.recognition;
  if (r.tier === "corroborated") {
    return {
      factor: "recognized-organizer",
      points: recognizedWeight,
      evidence: `${noun} corroborated: ${r.evidence[0]}`,
    };
  }
  if (r.tier === "established") {
    return {
      factor: "established-organizer",
      points: establishedWeight,
      evidence: `${noun} has a sustained presence: ${r.evidence[0]}`,
    };
  }
  return null;
}

export function scoreHackathon(input: ScoreInput, now = new Date()): ScoreResult {
  const excluded = exclusionFor(input, now);
  const reasons: ScoreReason[] = [];
  const labels: HighlightLabel[] = [];
  const w = SCORING.hackathon;

  const recognition = recognitionPoints(
    input,
    w.recognizedOrganizer,
    w.establishedOrganizer,
    "Organiser",
  );
  if (recognition) {
    reasons.push(recognition);
    if (recognition.factor === "recognized-organizer") labels.push("recognized-organizer");
  }

  const prize = statedPrize(input.descriptionText);
  if (prize) {
    if (isHighPrize(prize)) {
      reasons.push({
        factor: "high-prize-pool",
        points: w.highPrize,
        evidence: `States a prize of ${prize.raw} (read as ${groupDigits(prize.amount, prize.currency)} ${prize.currency}).`,
      });
      labels.push("high-prize-pool");
    } else {
      reasons.push({
        factor: "stated-prize",
        points: w.statedPrize,
        evidence: `States a prize of ${prize.raw}.`,
      });
    }
  }

  /*
   * Registration being open is evidenced by a deadline in the future. A
   * listing with no stated deadline earns nothing here rather than being
   * assumed open — we genuinely do not know, and most hackathon sources
   * state one when it matters.
   */
  if (input.deadline && input.deadline.getTime() > now.getTime()) {
    const days = daysBetween(input.deadline, now);
    reasons.push({
      factor: "registration-open",
      points: w.registrationOpen,
      evidence: `Registration closes in ${Math.round(days)} day(s), on ${input.deadline.toISOString().slice(0, 10)}.`,
    });
    if (days <= CLOSING_SOON_DAYS) labels.push("closing-soon");
  }

  const fresh = freshnessPoints(input, now, w.freshness);
  if (fresh) reasons.push(fresh);

  /*
   * Completeness: can a reader act on this without leaving the page? Each
   * field is a fact the source stated, so this measures the listing's own
   * quality rather than our processing of it.
   */
  const complete = [
    input.location !== null,
    input.descriptionText !== null && input.descriptionText.length > 200,
    input.deadline !== null,
    input.skills.length > 0,
  ].filter(Boolean).length;
  if (complete > 0) {
    reasons.push({
      factor: "completeness",
      points: Math.round((w.completeness * complete) / 4),
      evidence: `${complete} of 4 detail fields stated (location, description, deadline, skills).`,
    });
  }

  return finish("hackathon", input, reasons, labels, excluded, now);
}

export function scoreInternship(input: ScoreInput, now = new Date()): ScoreResult {
  const excluded = exclusionFor(input, now);
  const reasons: ScoreReason[] = [];
  const labels: HighlightLabel[] = [];
  const w = SCORING.internship;

  const recognition = recognitionPoints(
    input,
    w.recognizedEmployer,
    w.establishedEmployer,
    "Employer",
  );
  if (recognition) {
    reasons.push(recognition);
    if (recognition.factor === "recognized-organizer") labels.push("recognized-organizer");
  }

  /*
   * Compensation counts only when the employer stated it. "undisclosed" and
   * "unpaid" are real, distinct answers and neither is a number — see
   * `catalog/card.ts`, which keeps the same distinction for display. A high
   * figure is NOT treated as higher quality: the points are for having said
   * anything at all, because what a reader needs is to know before they
   * apply, and rewarding size would rank a vague six-figure range above a
   * clearly stated stipend.
   */
  if (input.compensationKind === "paid" && input.compensationRaw) {
    reasons.push({
      factor: "stated-compensation",
      points: w.statedCompensation,
      evidence: `States compensation: "${input.compensationRaw.slice(0, 80)}".`,
    });
    labels.push("stated-stipend");
  }

  const fresh = freshnessPoints(input, now, w.freshness);
  if (fresh) reasons.push(fresh);

  const eligibility = [input.gradBatches.length > 0, input.degrees.length > 0, input.skills.length > 0]
    .filter(Boolean).length;
  if (eligibility > 0) {
    reasons.push({
      factor: "eligibility-clarity",
      points: Math.round((w.eligibilityClarity * eligibility) / 3),
      evidence: `${eligibility} of 3 eligibility fields stated (batch, degree, skills).`,
    });
  }

  /*
   * Location clarity is about the reader being able to tell whether they can
   * take the role. A resolved country, or an explicit remote mode, both
   * answer that. Remote alone is never read as "open to India" — that
   * inference is wrong often enough that the whole catalogue refuses it.
   */
  if (input.country !== null) {
    reasons.push({
      factor: "location-clarity",
      points: w.locationClarity,
      evidence: `Location resolves to ${input.country}.`,
    });
  } else if (input.mode === "REMOTE") {
    reasons.push({
      factor: "location-clarity",
      points: Math.round(w.locationClarity / 2),
      evidence: "Stated remote, though no country was resolved, so eligibility is unknown.",
    });
  }

  if (input.linkStatus === "OK") {
    reasons.push({
      factor: "valid-link",
      points: w.validLink,
      evidence: "The application link was checked and reached the posting.",
    });
  }

  return finish("internship", input, reasons, labels, excluded, now);
}

/** Total, clamp, and attach the labels the result has earned. */
function finish(
  strategy: Strategy,
  input: ScoreInput,
  reasons: ScoreReason[],
  labels: HighlightLabel[],
  excluded: string | null,
  now: Date,
): ScoreResult {
  const raw = reasons.reduce((sum, r) => sum + r.points, 0);
  const score = Math.max(0, Math.min(100, raw));

  const basis = input.postedAt ?? input.createdAt;
  if (daysBetween(now, basis) <= RECENT_DAYS) labels.push("recently-added");

  if (!excluded && score >= FEATURED_THRESHOLD) labels.push("featured");

  /*
   * "Top internship" is gated on the listing actually being an internship,
   * not on the strategy that scored it. The internship strategy also scores
   * FULL_TIME and PART_TIME roles — they are judged on the same factors —
   * so keying the label off the strategy put "Top internship" on a
   * full-time Account Executive posting, which is a claim the listing does
   * not support. Caught against the live catalogue, not by a unit test.
   */
  if (input.type === "INTERNSHIP" && !excluded && score >= FEATURED_THRESHOLD) {
    labels.push("top-internship");
  }

  return {
    strategy,
    score: excluded ? 0 : score,
    // Deduplicated and order-stable, so snapshots and tests do not flap.
    labels: [...new Set(labels)],
    reasons,
    excluded,
  };
}

/** Score a listing with whichever strategy its type calls for. */
export function scoreListing(input: ScoreInput, now = new Date()): ScoreResult | null {
  const strategy = strategyFor(input.type);
  if (!strategy) return null;
  return strategy === "hackathon" ? scoreHackathon(input, now) : scoreInternship(input, now);
}
