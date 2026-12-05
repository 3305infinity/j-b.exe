/**
 * Currency conversion for comparison only.
 *
 * These are STATIC approximate rates captured on the date below. They are not
 * live, they will drift, and a converted figure must never be presented as
 * the employer's stated compensation — that is what `rawText` is for.
 *
 * Replacing this with a real FX feed means changing `getRate` and nothing
 * else. Every converted value carries `conversionRateDate` so a stale rate is
 * visible rather than silent.
 */

/** The day these rates were recorded. Surfaced with every conversion. */
export const RATE_DATE = "2026-12-04";

/** Units of INR per 1 unit of the key currency. */
const INR_PER_UNIT: Record<string, number> = {
  INR: 1,
  USD: 84,
  EUR: 91,
  GBP: 107,
  CAD: 61,
  AUD: 55,
  SGD: 63,
  AED: 23,
  CHF: 95,
  JPY: 0.55,
  SEK: 8,
  NOK: 7.7,
  DKK: 12.2,
  PLN: 21,
  ZAR: 4.7,
  NZD: 50,
  HKD: 10.8,
  CNY: 11.6,
  BRL: 14.5,
  MXN: 4.2,
  ILS: 23,
};

/** Symbols and words that identify a currency in free text. */
const CURRENCY_TOKENS: { pattern: RegExp; code: string }[] = [
  { pattern: /₹|\bINR\b|\brs\.?\b|\brupees?\b|\blpa\b|\blakhs?\b|\bcrores?\b/i, code: "INR" },
  { pattern: /\bUSD\b|\bUS\$|\bdollars?\b/i, code: "USD" },
  { pattern: /€|\bEUR\b|\beuros?\b/i, code: "EUR" },
  { pattern: /£|\bGBP\b|\bpounds?\b|\bquid\b/i, code: "GBP" },
  { pattern: /\bCAD\b|\bC\$/i, code: "CAD" },
  { pattern: /\bAUD\b|\bA\$/i, code: "AUD" },
  { pattern: /\bSGD\b|\bS\$/i, code: "SGD" },
  { pattern: /\bAED\b|\bdirhams?\b/i, code: "AED" },
  { pattern: /\bCHF\b/i, code: "CHF" },
  { pattern: /¥|\bJPY\b|\byen\b/i, code: "JPY" },
  { pattern: /\bSEK\b|\bkr\b/i, code: "SEK" },
  { pattern: /\bPLN\b|\bz[łl]\b/i, code: "PLN" },
  // "$" alone is ambiguous; tested last so a qualified symbol wins.
  { pattern: /\$/, code: "USD" },
];

export function detectCurrency(text: string): string | null {
  for (const token of CURRENCY_TOKENS) {
    if (token.pattern.test(text)) return token.code;
  }
  return null;
}

export function getRate(currency: string): number | null {
  return INR_PER_UNIT[currency.toUpperCase()] ?? null;
}

export function supportedCurrencies(): string[] {
  return Object.keys(INR_PER_UNIT);
}

/** Divisor to turn one period's amount into a monthly amount. */
const PERIODS_PER_MONTH: Record<string, number> = {
  hour: 160, // A 40-hour week, averaged. Approximate by nature.
  day: 22,
  week: 4.33,
  month: 1,
  year: 1 / 12,
};

export function toMonthly(amount: number, period: string): number | null {
  const factor = PERIODS_PER_MONTH[period];
  if (factor === undefined) return null;
  return amount * factor;
}

export interface ConversionResult {
  monthlyInr: number | null;
  rate: number | null;
  rateDate: string | null;
  isApproximate: boolean;
}

/**
 * Converts an amount in `currency` per `period` into monthly INR.
 *
 * Returns nulls rather than guessing when the currency is unsupported — a
 * made-up number here would silently corrupt every salary filter.
 */
export function convertToMonthlyInr(
  amount: number | null,
  currency: string | null,
  period: string | null,
): ConversionResult {
  if (amount === null || !currency || !period) {
    return { monthlyInr: null, rate: null, rateDate: null, isApproximate: false };
  }

  const rate = getRate(currency);
  if (rate === null) {
    return { monthlyInr: null, rate: null, rateDate: null, isApproximate: false };
  }

  const monthly = toMonthly(amount, period);
  if (monthly === null) {
    return { monthlyInr: null, rate: null, rateDate: null, isApproximate: false };
  }

  return {
    monthlyInr: Math.round(monthly * rate),
    rate,
    rateDate: RATE_DATE,
    // Anything that crossed a currency or a period is an estimate.
    isApproximate: currency.toUpperCase() !== "INR" || period !== "month",
  };
}
