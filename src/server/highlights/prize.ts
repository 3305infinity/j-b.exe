import type { StatedPrize } from "@/server/highlights/types";

/**
 * The prize a hackathon states, in the hackathon's own words.
 *
 * ## Why this is so conservative
 *
 * The brief permits prize pool as a ranking factor "only when explicitly
 * stated and verifiable", and separately forbids inventing one. A loose
 * parser is how you end up inventing one: hackathon copy is full of numbers
 * that are not prizes — team sizes, dates, participant counts, "top 100
 * teams", "500 registration fee", "24 hours". Matching any currency-looking
 * number near the word "prize" produces confident nonsense.
 *
 * So three things must all hold before a number is believed:
 *
 *   1. A **prize word** appears (prize, pool, reward, bounty, winner...).
 *   2. A **currency** is explicit — a symbol or an ISO code. A bare "50,000"
 *      is not a prize, because we cannot tell rupees from dollars from
 *      reputation points, and guessing the currency is guessing the value.
 *   3. The two are **within a short span of each other**, so a prize word in
 *      one paragraph cannot adopt a number from the next.
 *
 * Anything that fails is simply not a prize. The listing still competes on
 * every other factor; it just does not earn the prize label. The failure
 * mode is a good hackathon ranked slightly lower, which is much cheaper than
 * a label claiming money that was never offered.
 *
 * The matched text is returned verbatim so the UI and the admin screen can
 * show *what was read*, not just what was concluded.
 */

/** Words that make a nearby amount a prize rather than a fee or a date. */
const PRIZE_WORD =
  /\b(?:prize|prizes|pool|reward|rewards|winner|winners|runner[-\s]?up|bounty|bounties|worth)\b/i;

/** Words that mean the opposite, and veto a match in the same span. */
const NEGATIVE_WORD =
  /\b(?:fee|fees|cost|price|ticket|salary|stipend|per\s*month|subscription)\b/i;

/**
 * An explicit amount with its currency.
 *
 * Numbered groups rather than named ones: this project targets ES2017, where
 * named capture groups are a syntax error rather than a nicety.
 *
 * Two alternatives, currency-first and amount-first:
 *   1 symbol   2 leading code   3 digits   4 multiplier
 *   5 digits   6 multiplier     7 trailing code
 *
 * The digit run is `\d+` followed by optional groups, so both `25000` and
 * `1,00,000` parse. Requiring the separators truncated every ungrouped
 * number to its first three digits — `25000` was read as `250`.
 */
const AMOUNT =
  /(?:([₹$€£¥])|\b(INR|USD|EUR|GBP|SGD|AED|AUD|CAD|JPY)\b)\s*(\d+(?:[, ]\d{2,3})*(?:\.\d+)?)\s*(lakhs|lakh|crores|crore|million|thousand|cr|[KkLlMm])?|(\d+(?:[, ]\d{2,3})*(?:\.\d+)?)\s*(lakhs|lakh|crores|crore|million|thousand|cr|[KkLlMm])?\s*\b(INR|USD|EUR|GBP|SGD|AED|AUD|CAD|JPY)\b/gi;

const SYMBOL_TO_CODE: Record<string, string> = {
  "₹": "INR",
  $: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
};

/** How far apart a prize word and an amount may be and still be related. */
const MAX_SPAN = 60;

function multiplierFor(raw: string | undefined): number {
  if (!raw) return 1;
  const m = raw.toLowerCase();
  if (m === "k" || m === "thousand") return 1_000;
  if (m === "l" || m === "lakh" || m === "lakhs") return 100_000;
  if (m === "cr" || m === "crore" || m === "crores") return 10_000_000;
  if (m === "m" || m === "million") return 1_000_000;
  return 1;
}

function toNumber(digits: string): number {
  return Number(digits.replace(/[, ]/g, ""));
}

/**
 * The largest explicitly stated prize in the text, or null.
 *
 * The largest, because hackathons list several tiers and the pool is the
 * headline figure a reader cares about. Null whenever the evidence does not
 * meet all three conditions above.
 */
export function statedPrize(text: string | null | undefined): StatedPrize | null {
  if (!text) return null;

  // Bounded: descriptions can be enormous and this runs over every candidate.
  const haystack = text.slice(0, 20_000);

  let best: StatedPrize | null = null;

  AMOUNT.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AMOUNT.exec(haystack)) !== null) {
    // A zero-length match would spin forever; defensive, and free.
    if (match[0].length === 0) {
      AMOUNT.lastIndex++;
      continue;
    }

    const index = match.index;
    const from = Math.max(0, index - MAX_SPAN);
    const to = Math.min(haystack.length, index + match[0].length + MAX_SPAN);
    const span = haystack.slice(from, to);

    if (!PRIZE_WORD.test(span)) continue;
    if (NEGATIVE_WORD.test(span)) continue;

    const digits = match[3] ?? match[5];
    if (!digits) continue;

    const symbol = match[1];
    const currency = (symbol ? SYMBOL_TO_CODE[symbol] : undefined)
      ?? match[2]?.toUpperCase()
      ?? match[7]?.toUpperCase();
    if (!currency) continue;

    const amount = toNumber(digits) * multiplierFor(match[4] ?? match[6]);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    if (!best || amount > best.amount) {
      best = { amount, currency, raw: match[0].trim() };
    }
  }

  return best;
}

/**
 * Is a stated prize large enough to call "high"?
 *
 * Thresholds are per-currency because a number is not a value: 50,000 rupees
 * and 50,000 dollars differ by two orders of magnitude, and one threshold
 * for both would either label every Indian hackathon or none of them.
 * Currencies not listed are never called high — we would be guessing an
 * exchange rate, and the label claims a fact.
 */
export const HIGH_PRIZE_THRESHOLD: Record<string, number> = {
  INR: 100_000,
  USD: 2_000,
  EUR: 2_000,
  GBP: 1_500,
  SGD: 2_500,
  AED: 7_000,
  AUD: 3_000,
  CAD: 2_500,
  JPY: 250_000,
};

export function isHighPrize(prize: StatedPrize | null): boolean {
  if (!prize) return false;
  const threshold = HIGH_PRIZE_THRESHOLD[prize.currency];
  return threshold !== undefined && prize.amount >= threshold;
}
