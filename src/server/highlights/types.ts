/**
 * What the highlight scorer reads, and what it produces.
 *
 * Deliberately a plain data shape with no Prisma types in it: the scorers
 * are pure functions over this, so every rule can be tested with a literal
 * instead of a database. `gather.ts` is the only thing that knows how to
 * build one of these from rows.
 */

export type Strategy = "hackathon" | "internship";

/**
 * How well corroborated an organisation is **by our own catalogue**.
 *
 * This is the honest ceiling on what this product can know. It is not a
 * reputation score, it cannot tell a famous company from an obscure one,
 * and it is named for what it actually measures so that nobody later reads
 * it as prestige. See `recognition.ts` for why each signal counts.
 */
export type RecognitionTier =
  /** Several independent sources carry this organisation. */
  | "corroborated"
  /** One source, but a sustained and verifiable presence. */
  | "established"
  /** Present, with nothing beyond a single recent listing. */
  | "unverified";

export interface RecognitionSignal {
  tier: RecognitionTier;
  /** Distinct ingestion sources that have carried this organisation. */
  distinctSources: number;
  /** Live listings currently in the catalogue. */
  liveListings: number;
  /** Days between the first listing we ever saw and now. */
  daysPresent: number;
  /** The organisation states a website or domain of its own. */
  hasOwnDomain: boolean;
  /** A human curated this organisation into a maintained list. */
  curated: boolean;
  /** One line per signal that fired, for the audit trail. */
  evidence: string[];
}

/** A prize that the listing itself states, in its own words. */
export interface StatedPrize {
  /** Normalised to a single number in `currency`. */
  amount: number;
  /** ISO code where one was stated, else the symbol we matched. */
  currency: string;
  /** The exact substring matched, kept verbatim as the evidence. */
  raw: string;
}

/** Everything one listing contributes to its own score. */
export interface ScoreInput {
  id: string;
  title: string;
  type: string;
  companyName: string;

  /** Resolved country, or null. Never guessed. */
  country: string | null;
  location: string | null;
  mode: string;

  /** Employer's stated posting date, when there is one. */
  postedAt: Date | null;
  /** When the row entered our catalogue. Always present. */
  createdAt: Date;
  deadline: Date | null;

  lifecycle: string;
  publication: string;
  /** Result of the link checker. PENDING means not yet checked. */
  linkStatus: string;
  applicationUrl: string;

  /** Stated compensation, from the intelligence layer. Never inferred. */
  compensationKind: string | null;
  compensationRaw: string | null;

  /** Free text the prize parser reads. */
  descriptionText: string | null;

  /** Stated eligibility facts, used only for completeness scoring. */
  gradBatches: number[];
  degrees: string[];
  skills: string[];

  recognition: RecognitionSignal;
}

export interface ScoreReason {
  /** Stable factor id, so a test can assert on it. */
  factor: string;
  points: number;
  /** Why those points were awarded, in plain words. */
  evidence: string;
}

/** A label is only ever attached when a factor proved it. */
export type HighlightLabel =
  | "featured"
  | "high-prize-pool"
  | "recognized-organizer"
  | "top-internship"
  | "recently-added"
  | "trending"
  | "stated-stipend"
  | "closing-soon";

export interface ScoreResult {
  strategy: Strategy;
  /** 0..100. */
  score: number;
  labels: HighlightLabel[];
  reasons: ScoreReason[];
  /** Set when the listing may not be highlighted at all, and why. */
  excluded: string | null;
}
