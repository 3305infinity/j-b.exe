/**
 * What "trending" means here, and what it deliberately does not mean.
 *
 * ## Not the biggest view count
 *
 * The brief is explicit that trending must not simply be the largest
 * historical view count, and the reason is worth stating: a total-views
 * ranking is a ratchet. The listing that has been up longest wins, it wins
 * because it won yesterday, and the section calcifies into the same handful
 * of rows forever while genuinely interesting new listings never surface.
 * It also rewards exactly the wrong thing — age — in a product whose whole
 * value is freshness.
 *
 * So trending is a **rate**, measured inside a window, with age working
 * against a listing rather than for it.
 *
 * ## Why quality score is not an input
 *
 * Trending and Featured are two different claims. Featured says "we judge
 * this to be good"; Trending says "people are looking at this". Feeding the
 * quality score into trending would make the second claim a restatement of
 * the first, and the section would stop carrying information. They are kept
 * independent so that a modest listing people genuinely care about can
 * appear, which is the only reason to have the section at all.
 *
 * ## Why votes are weighted so lightly
 *
 * Votes are the cheapest signal to manufacture — one click, and anonymous
 * visitors can cast them. Views need a distinct viewer per day; confirmed
 * applications need somebody to come back and say they applied, which is
 * the most expensive signal to fake and the most meaningful. The weights
 * follow that ordering, and the vote term is capped so a brigade cannot
 * dominate the section however many accounts it brings.
 */

export interface TrendingInput {
  /** Unique viewers inside the window. */
  recentViews: number;
  /** Net votes (up minus down) inside the window. */
  recentNetVotes: number;
  /** Confirmed applications inside the window. */
  recentApplications: number;
  /** Hours since the listing entered the catalogue. */
  ageHours: number;
}

export const TRENDING_CONFIG = {
  /** The window engagement is measured over. */
  windowHours: 72,
  viewWeight: 1,
  voteWeight: 2,
  applicationWeight: 6,
  /**
   * Most a listing can earn from votes, however many it has.
   *
   * The anti-brigading cap. Without it, votes are both the easiest signal
   * to produce and unbounded, which is the combination that makes a
   * trending section worth attacking.
   */
  maxVoteContribution: 20,
  /**
   * Gravity, as in the classic Hacker News ranking. Higher sinks old items
   * faster. 1.5 keeps a day-old item competitive and an eight-day-old one
   * effectively out.
   */
  gravity: 1.5,
  /** Softens the curve so a brand-new item is not divided by ~zero. */
  ageOffsetHours: 4,
} as const;

/**
 * Score one listing's current momentum.
 *
 * Returns 0 for anything with no engagement at all, so a listing nobody has
 * touched can never appear in the section through age alone.
 */
export function trendingScore(
  input: TrendingInput,
  config = TRENDING_CONFIG,
): number {
  const votes = Math.max(0, input.recentNetVotes);
  const voteTerm = Math.min(
    config.maxVoteContribution,
    votes * config.voteWeight,
  );

  const engagement =
    input.recentViews * config.viewWeight +
    voteTerm +
    input.recentApplications * config.applicationWeight;

  if (engagement <= 0) return 0;

  const age = Math.max(0, input.ageHours) + config.ageOffsetHours;
  return engagement / Math.pow(age, config.gravity);
}

/** The cutoff instant for the trending window. */
export function windowStart(now = new Date(), config = TRENDING_CONFIG): Date {
  return new Date(now.getTime() - config.windowHours * 3_600_000);
}
