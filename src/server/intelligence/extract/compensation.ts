import {
  convertToMonthlyInr,
  detectCurrency,
} from "@/server/intelligence/compensation/currency";
import {
  evidenceFor,
  firstMatch,
  snippetAround,
} from "@/server/intelligence/extract/support";
import {
  unknownField,
  type Evidence,
  type NormalizedCompensation,
  type SalaryPeriod,
} from "@/server/intelligence/types";

/**
 * Compensation extraction and normalisation.
 *
 * The distinction that matters most: **undisclosed is not unpaid.**
 *
 *  - The employer said nothing  -> `undisclosed`
 *  - The employer said "unpaid" -> `unpaid`
 *
 * Collapsing those would tell a student a job pays nothing when the truth is
 * that nobody knows. They are kept as separate `kind` values and never
 * default into one another.
 */

/** Only an explicit statement counts as unpaid. */
const UNPAID_PATTERNS = [
  /\b(unpaid|no stipend|without (?:any )?(?:stipend|compensation|pay)|voluntary(?:\s+position)?|pro[\s-]?bono)\b/i,
  /\bstipend\s*:?\s*(?:none|nil|n\/?a|0|zero)\b/i,
];

/** Explicitly withheld — still "undisclosed", but the employer said so. */
const UNDISCLOSED_PATTERNS = [
  /\b(competitive (?:salary|compensation|package)|salary (?:is )?(?:negotiable|commensurate|depends|doe)|as per (?:company )?(?:norms|standards|industry)|market (?:rate|standard)|not disclosed|confidential)\b/i,
];

/** Performance- or equity-linked only. */
const PERFORMANCE_PATTERNS = [
  /\b(performance[\s-]based|commission[\s-]only|equity[\s-]only|revenue share|profit share)\b/i,
];

const PERIOD_PATTERNS: [SalaryPeriod, RegExp][] = [
  ["year", /\b(per annum|p\.?a\.?|\/\s*(?:yr|year)|annual(?:ly)?|lpa|per year|yearly)\b/i],
  ["month", /\b(per month|p\.?m\.?|\/\s*(?:mo|month)|monthly|per mo\b)\b/i],
  ["week", /\b(per week|\/\s*(?:wk|week)|weekly)\b/i],
  ["day", /\b(per day|\/\s*day|daily|per diem)\b/i],
  ["hour", /\b(per hour|\/\s*(?:hr|hour)|hourly|an hour)\b/i],
];

export function detectPeriod(text: string): SalaryPeriod | null {
  for (const [period, pattern] of PERIOD_PATTERNS) {
    if (pattern.test(text)) return period;
  }
  return null;
}

/**
 * Parses number tokens, honouring Indian magnitude words.
 *
 * "12 LPA" is 1,200,000 per year; "50k" is 50,000; "1.5 crore" is 15,000,000.
 */
function parseAmounts(text: string): number[] {
  const amounts: number[] = [];
  const pattern =
    /(\d[\d,]*(?:\.\d+)?)\s*(k\b|lakhs?\b|lacs?\b|lpa\b|crores?\b|cr\b|m\b|mn\b)?/gi;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const base = Number(match[1].replace(/,/g, ""));
    if (!Number.isFinite(base) || base === 0) continue;

    const unit = (match[2] ?? "").toLowerCase().trim();
    let value = base;

    if (unit === "k") value = base * 1_000;
    else if (/^(lakh|lakhs|lac|lacs|lpa)$/.test(unit)) value = base * 100_000;
    else if (/^(crore|crores|cr)$/.test(unit)) value = base * 10_000_000;
    else if (/^(m|mn)$/.test(unit)) value = base * 1_000_000;

    amounts.push(value);
  }

  return amounts;
}

/**
 * Figures that are obviously not pay.
 *
 * Years ("2027"), small counts ("3 years"), and percentages leak into any
 * naive number scan. Without this guard a "2027 batch" line becomes a salary.
 */
function plausibleAmount(value: number, period: SalaryPeriod): boolean {
  switch (period) {
    case "hour":
      return value >= 1 && value <= 100_000;
    case "day":
      return value >= 10 && value <= 1_000_000;
    case "week":
      return value >= 50 && value <= 5_000_000;
    case "month":
      return value >= 100 && value <= 100_000_000;
    case "year":
      return value >= 1_000 && value <= 1_000_000_000;
  }
}

export interface CompensationExtraction {
  compensation: NormalizedCompensation;
  evidence: Evidence<string>;
}

const UNDISCLOSED: NormalizedCompensation = {
  kind: "undisclosed",
  rawText: null,
  currency: null,
  period: null,
  min: null,
  max: null,
  monthlyInrMin: null,
  monthlyInrMax: null,
  conversionRate: null,
  conversionRateDate: null,
  isApproximate: false,
};

/**
 * Extracts compensation.
 *
 * `structured` is the source API's own salary fields, which are far more
 * reliable than prose and are used when present.
 */
export function extractCompensation(options: {
  description: string;
  rawText?: string | null;
  structured?: {
    min: number | null;
    max: number | null;
    currency: string | null;
    period: string | null;
  };
}): CompensationExtraction {
  const { description, rawText, structured } = options;

  /* --- 1. Structured data from the source wins. ------------------------- */
  if (
    structured &&
    (structured.min !== null || structured.max !== null) &&
    structured.period
  ) {
    const currency = structured.currency ?? "INR";
    const period = structured.period as SalaryPeriod;

    const lower = convertToMonthlyInr(structured.min, currency, period);
    const upper = convertToMonthlyInr(structured.max, currency, period);

    return {
      compensation: {
        kind: "paid",
        rawText: rawText ?? null,
        currency,
        period,
        min: structured.min,
        max: structured.max,
        monthlyInrMin: lower.monthlyInr,
        monthlyInrMax: upper.monthlyInr,
        conversionRate: lower.rate ?? upper.rate,
        conversionRateDate: lower.rateDate ?? upper.rateDate,
        isApproximate: lower.isApproximate || upper.isApproximate,
      },
      evidence: {
        value: rawText ?? `${structured.min ?? ""}–${structured.max ?? ""}`,
        snippet: null,
        offset: null,
        confidence: 0.95,
        method: "source-field",
        assertion: "explicit",
        note: "Supplied as structured data by the source API",
      },
    };
  }

  const haystack = [rawText, description].filter(Boolean).join("\n");

  if (!haystack.trim()) {
    return {
      compensation: UNDISCLOSED,
      evidence: unknownField<string>(
        "pattern",
        "No description or salary text to read",
      ),
    };
  }

  /* --- 2. Explicit "unpaid". Checked before any number parsing. --------- */
  for (const pattern of UNPAID_PATTERNS) {
    const found = firstMatch(haystack, pattern);
    if (found) {
      return {
        compensation: { ...UNDISCLOSED, kind: "unpaid", rawText: found.match[0] },
        evidence: evidenceFor({
          value: found.match[0],
          text: haystack,
          index: found.index,
          matchLength: found.match[0].length,
          confidence: 0.9,
          method: "pattern",
          note: "Employer explicitly states the role is unpaid",
        }),
      };
    }
  }

  for (const pattern of PERFORMANCE_PATTERNS) {
    const found = firstMatch(haystack, pattern);
    if (found) {
      return {
        compensation: {
          ...UNDISCLOSED,
          kind: "performance-based",
          rawText: found.match[0],
        },
        evidence: evidenceFor({
          value: found.match[0],
          text: haystack,
          index: found.index,
          matchLength: found.match[0].length,
          confidence: 0.82,
          method: "pattern",
          note: "Compensation is performance- or equity-linked",
        }),
      };
    }
  }

  /* --- 3. A figure with a period. --------------------------------------- */
  const period = detectPeriod(haystack);

  if (period) {
    // Read amounts from the sentence the period word sits in, so a stray
    // number elsewhere in the description cannot become the salary.
    const periodMatch = PERIOD_PATTERNS.find(([p]) => p === period)!;
    const located = firstMatch(haystack, periodMatch[1]);

    // The line or sentence the period sits in — not a raw character window,
    // which would drag in neighbouring paragraphs and make `rawText` a blob
    // rather than the employer's actual wording.
    const window = located
      ? snippetAround(haystack, located.index, located.match[0].length)
      : haystack;
    const windowStart = located?.index ?? 0;

    const amounts = parseAmounts(window).filter((a) =>
      plausibleAmount(a, period),
    );

    if (amounts.length > 0) {
      const currency = detectCurrency(window) ?? detectCurrency(haystack);
      const min = Math.min(...amounts);
      const max = Math.max(...amounts);

      const lower = convertToMonthlyInr(min, currency, period);
      const upper = convertToMonthlyInr(max, currency, period);

      return {
        compensation: {
          kind: "paid",
          rawText: window.trim(),
          currency,
          period,
          min,
          max: max === min ? null : max,
          monthlyInrMin: lower.monthlyInr,
          monthlyInrMax: max === min ? null : upper.monthlyInr,
          conversionRate: lower.rate,
          conversionRateDate: lower.rateDate,
          isApproximate: lower.isApproximate,
        },
        evidence: evidenceFor({
          value: window.trim(),
          text: haystack,
          index: windowStart,
          matchLength: located?.match[0].length ?? 0,
          confidence: currency ? 0.78 : 0.6,
          method: "pattern",
          note: currency
            ? "Amount and period found together"
            : "Amount and period found, but no currency stated",
        }),
      };
    }
  }

  /* --- 3b. A stated figure with no period word. ------------------------- */
  /**
   * Plenty of employers state pay without ever writing "per year":
   *
   *   "The San Francisco, CA OTE range for this role is $170,000 - $240,000."
   *
   * Step 3 above requires a period word and so dropped every one of these,
   * reporting a posting that clearly states its pay as `undisclosed`. On a
   * real Greenhouse board that was 57 of 66 postings that named a salary.
   *
   * The amount and the currency here are genuinely evidenced — they are
   * printed in the description. The *period* is not, so it stays null. We
   * surface the employer's own wording and decline to normalise it, rather
   * than inventing "per year" to make the figure sort nicely. A null period
   * means `monthlyInr*` stays null, so these are correctly excluded from
   * stipend filtering: an unnormalisable figure is not a match.
   */
  {
    const currencyHit =
      firstMatch(haystack, /[$₹€£]\s?[0-9][0-9,.]*/) ??
      firstMatch(haystack, /\b(?:USD|INR|EUR|GBP|Rs\.?)\s?[0-9][0-9,.]*/i);

    if (currencyHit) {
      const window = snippetAround(
        haystack,
        currencyHit.index,
        currencyHit.match[0].length,
      );

      // Reuse the yearly plausibility floor only as a sanity bound — it is
      // the loosest of the five and keeps out version numbers and counts.
      const amounts = parseAmounts(window).filter((a) => a >= 1_000);

      if (amounts.length > 0) {
        const currency = detectCurrency(window) ?? detectCurrency(haystack);
        const min = Math.min(...amounts);
        const max = Math.max(...amounts);

        return {
          compensation: {
            kind: "paid",
            rawText: window.trim(),
            currency,
            // Stated nowhere, so recorded nowhere.
            period: null,
            min,
            max: max === min ? null : max,
            monthlyInrMin: null,
            monthlyInrMax: null,
            conversionRate: null,
            conversionRateDate: null,
            isApproximate: false,
          },
          evidence: evidenceFor({
            value: window.trim(),
            text: haystack,
            index: currencyHit.index,
            matchLength: currencyHit.match[0].length,
            // Lower than the with-period case: we know what, not how often.
            confidence: 0.62,
            method: "pattern",
            note: "Amount stated without a pay period; the period is left unknown rather than assumed",
          }),
        };
      }
    }
  }

  /* --- 4. Explicitly withheld. ------------------------------------------ */
  for (const pattern of UNDISCLOSED_PATTERNS) {
    const found = firstMatch(haystack, pattern);
    if (found) {
      return {
        compensation: { ...UNDISCLOSED, rawText: found.match[0] },
        evidence: evidenceFor({
          value: found.match[0],
          text: haystack,
          index: found.index,
          matchLength: found.match[0].length,
          confidence: 0.75,
          method: "pattern",
          note: "Employer mentions compensation but withholds the figure",
        }),
      };
    }
  }

  /* --- 5. Nothing said at all. ------------------------------------------ */
  return {
    compensation: UNDISCLOSED,
    evidence: unknownField<string>(
      "pattern",
      "Compensation not mentioned. This is not the same as unpaid.",
    ),
  };
}
