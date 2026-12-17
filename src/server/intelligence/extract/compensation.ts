import {
  convertToMonthlyInr,
  detectCurrency,
} from "@/server/intelligence/compensation/currency";
import {
  allMatches,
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
 * Words that mean this sentence is about pay.
 *
 * A number only becomes a salary if something says so. Either the figure
 * carries its own currency marker, or the sentence uses one of these.
 */
const PAY_CONTEXT =
  /\b(salar(?:y|ies)|compensation|stipend|ctc|package|remuneration|pay(?:check|ment|scale)?|wage|earn(?:ing)?s?|offer(?:ed)?\s+(?:is|at)|base\s+pay|ote|take[\s-]home|in[\s-]hand|lpa|emolument)\b/i;

/**
 * Words that mean this sentence is NOT about pay, however money-shaped
 * the number looks.
 *
 * This is the guard that was missing. A job description is full of large
 * figures that are not salaries — downloads, users, funding, revenue —
 * and without this they were being read as compensation:
 *
 *   "Our SDKs are downloaded 26M+ times per month."
 *       -> USD 26,000,000 per month
 *   "annual revenue now exceeds $100M"
 *       -> USD 100,000,000 per year
 *
 * Both were stored as real salaries. The first then multiplied out to
 * ₹2,184,000,000 per month, which overflowed the old int4 column and
 * threw away the whole extraction.
 */
const METRIC_CONTEXT = new RegExp(
  "\\b(" +
    [
      /*
       * Scale and audience. Deliberately excludes "employees", "people"
       * and "teams": they are too common in perk and pay sentences alike
       * ("a $500 setup if you're a remote employee") and headcount is
       * never written with a currency, so nothing is lost by omitting
       * them.
       */
      "downloads?", "downloaded", "users?", "customers?", "clients?",
      "subscribers?", "members?", "installs?", "requests?", "queries",
      "events?", "impressions?", "views?", "visits?", "transactions?",
      // Company finances.
      "revenue", "arr", "mrr", "gmv", "funding", "raised", "valuation",
      "valued", "market\\s+cap", "turnover", "profit", "loss",
      "investment", "portfolio", "aum", "assets\\s+under",
      /*
       * Named budgets only. A bare "budget" belongs to the benefit list —
       * "a learning budget of €1,500 a year" is a perk, not a company
       * metric — so the ones that really are company spend are listed.
       */
      "marketing\\s+budget", "project\\s+budget", "media\\s+budget",
      "advertising\\s+budget", "ad\\s+spend", "procurement\\s+budget",
      /*
       * Sales quotas. A sales job description states the number the hire
       * is expected to *bring in*, in the same currency and often the
       * same shape as a salary — "a $3M+ quota", "€10M+ TCV in deals".
       * Two such postings were still being read as pay after the first
       * round of guards, which is why these are here.
       */
      "quotas?", "targets?", "bookings?", "deals?", "pipelines?", "tcv",
      "acv", "contract\\s+value", "book\\s+of\\s+business", "sell(?:ing)?",
      "sold", "closing", "sales\\s+(?:experience|record|target|quota)",
      "cost\\s+savings", "p&l",
    ].join("|") +
    ")\\b",
  "i",
);

/**
 * The head noun of a sentence that is stating pay.
 *
 * Stronger evidence than `PAY_CONTEXT`: these words name the thing being
 * quoted, rather than merely appearing nearby. That distinction is what
 * lets a genuine salary mention a housing allowance without being
 * mistaken for one.
 */
const PAY_HEAD =
  /\b(salar(?:y|ies)|compensation|ctc|remuneration|emolument|base\s+pay|basic\s+pay|total\s+(?:comp(?:ensation)?|rewards?)|gross\s+pay|annual\s+pay|pay\s+(?:range|scale|band)|wage|ote|take[\s-]home|in[\s-]hand|lpa)\b/i;

/**
 * A sum attached to a perk rather than to pay.
 *
 * Employers list these in the same shape as a salary — a currency, an
 * amount, often a cadence — so shape alone cannot tell them apart. What
 * separates them is what the sentence is *about*:
 *
 *   "Remote Working Allowance — up to €1,250 every two years"
 *       the subject is the allowance        -> a benefit
 *   "The compensation is now €1168,50 per month including housing allowance"
 *       the subject is the compensation     -> pay
 *
 * So the word "allowance" cannot be excluded on its own; it has to be
 * read together with what it belongs to. `PAY_HEAD` wins whenever both
 * appear, which is exactly the second case.
 */
const BENEFIT_CONTEXT = new RegExp(
  [
    // A perk named by subject, then the money word that belongs to it.
    "\\b(?:home[\\s-]?office|work[\\s-]from[\\s-]home|remote[\\s-]working|equipment|hardware|laptop|desk|wellness|well[\\s-]?being|fitness|gym|health|learning|education|training|development|conference|books?|internet|phone|mobile|travel|commut\\w*|relocation|meal|food|lunch|childcare|creche|co[\\s-]?working|office\\s+setup)\\b[\\s\\w,-]{0,25}\\b(?:allowance|budget|stipend|benefit|reimbursement|credit|perk|fund|setup|subsidy)\\b",
    // The money word, then what it is for.
    "\\b(?:allowance|budget|stipend|credit|voucher|subsidy)\\b[\\s\\w,-]{0,30}\\b(?:to\\s+set\\s+up|to\\s+buy|for\\s+your|towards|to\\s+spend\\s+on)\\b",
    /*
     * A cadence no salary uses. Pay is quoted per hour, day, week, month
     * or year — never "every two years", and a one-off sum is by
     * definition not a rate.
     */
    "\\bevery\\s+(?:two|three|four|five|\\d+)\\s+years?\\b",
    "\\b(?:one[\\s-]?time|once[\\s-]off|signing\\s+bonus|joining\\s+bonus|referral\\s+bonus)\\b",
    "\\breimburs\\w+\\b",
  ].join("|"),
  "i",
);

/** What a money-bearing sentence is actually about. */
export type MoneySubject = "pay" | "benefit" | "metric" | "unknown";

/**
 * Decide what a sentence containing a sum of money is talking about.
 *
 * Ordered by how decisive the evidence is, strongest first. A metric is
 * never pay however it is phrased; an explicit pay head beats everything
 * below it; a perk beats a bare currency symbol, because the symbol only
 * says "money", not "your money".
 */
export function classifyMoneySentence(
  window: string,
  hasLocalCurrency: boolean,
): MoneySubject {
  if (METRIC_CONTEXT.test(window)) return "metric";
  if (PAY_HEAD.test(window)) return "pay";
  if (BENEFIT_CONTEXT.test(window)) return "benefit";
  if (hasLocalCurrency || PAY_CONTEXT.test(window)) return "pay";
  return "unknown";
}

function looksLikePay(window: string, hasLocalCurrency: boolean): boolean {
  return classifyMoneySentence(window, hasLocalCurrency) === "pay";
}

/**
 * A currency from elsewhere in the document — but only from a sentence
 * that is itself about pay.
 *
 * Falling back to "any currency symbol anywhere" is how "Salary: 50,000
 * per month" acquired USD from a "$250M in funding" paragraph three
 * sections above it. The amount was right and the currency was invented,
 * which is worse than having no currency at all: a wrong currency is
 * silently normalised into rupees and then filtered on.
 *
 * So a currency is only borrowed from a sentence that would itself have
 * been accepted as a pay statement. If there is no such sentence, the
 * currency stays null, the INR conversion stays null, and the figure is
 * excluded from salary filters rather than being wrong in them.
 */
function currencyFromPaySentences(haystack: string): string | null {
  const sites = [
    ...allMatches(haystack, /[$₹€£]\s?[0-9][0-9,.]*/g),
    ...allMatches(haystack, /\b(?:USD|INR|EUR|GBP|Rs\.?)\s?[0-9][0-9,.]*/gi),
  ].sort((a, b) => a.index - b.index);

  for (const site of sites) {
    const window = snippetAround(haystack, site.index, site[0].length);
    if (classifyMoneySentence(window, true) === "pay") {
      const currency = detectCurrency(window);
      if (currency) return currency;
    }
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
    const token = match[1];

    /*
     * A comma is a thousands separator here, except when it is a European
     * decimal point. "€1168,50 per month" was being read as €116,850 —
     * a hundredfold overstatement of a real wage.
     *
     * The two are distinguishable: grouping separators are always
     * followed by a further group, so a comma with exactly two digits and
     * nothing after it is a decimal comma. Indian lakh grouping also uses
     * two-digit groups ("1,50,000"), but never as the final one, so it is
     * unaffected.
     */
    const europeanDecimal = /,\d{2}$/.test(token) && !/,\d{3}/.test(token);
    const normalised = europeanDecimal
      ? token.replace(/\./g, "").replace(",", ".")
      : token.replace(/,/g, "");

    const base = Number(normalised);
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
  /*
   * Every place a pay period is written, not just the first.
   *
   * Taking only the first meant one unrelated "per month" — a download
   * count, a perk cadence — consumed the single attempt and the real
   * "₹50,000 per month" further down was never examined. Each occurrence
   * is now tried in document order and the first that is actually about
   * pay wins.
   */
  const periodSites = PERIOD_PATTERNS.flatMap(([p, pattern]) =>
    allMatches(haystack, pattern).map((m) => ({
      period: p,
      index: m.index,
      length: m[0].length,
    })),
  ).sort((a, b) => a.index - b.index);

  for (const site of periodSites) {
    // The line or sentence the period sits in — not a raw character window,
    // which would drag in neighbouring paragraphs and make `rawText` a blob
    // rather than the employer's actual wording.
    const window = snippetAround(haystack, site.index, site.length);
    const windowStart = site.index;
    const period = site.period;

    const amounts = parseAmounts(window).filter((a) =>
      plausibleAmount(a, period),
    );
    if (amounts.length === 0) continue;

    /*
     * A currency found in this sentence is evidence about this number. A
     * currency found three paragraphs away is not — that fallback is what
     * attributed "USD" to "26M+ times per month", because the same
     * description happened to mention a "USD$500 home office budget". So
     * the document-wide lookup is only consulted once the sentence has
     * already established that it is talking about pay.
     */
    const localCurrency = detectCurrency(window);

    if (looksLikePay(window, localCurrency !== null)) {
      const currency = localCurrency ?? currencyFromPaySentences(haystack);
      /*
       * Rounded to whole currency units, because the column is an
       * integer one. A stated figure can be fractional — "€1168,50 per
       * month", "$1,500.50" — and the employer's exact wording is kept
       * verbatim in rawText, so nothing is lost by storing the
       * comparable figure as a whole number.
       */
      const min = Math.round(Math.min(...amounts));
      const max = Math.round(Math.max(...amounts));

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
          matchLength: site.length,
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
    /*
     * Every currency-marked figure, not just the first.
     *
     * Taking the first meant a "$500 home office budget" mentioned above
     * the actual pay line won, and the real "€90K – €160K" below it was
     * never looked at. Each candidate is tested in turn and the first one
     * that is actually about pay is used.
     */
    const currencyHits = [
      ...allMatches(haystack, /[$₹€£]\s?[0-9][0-9,.]*/g),
      ...allMatches(haystack, /\b(?:USD|INR|EUR|GBP|Rs\.?)\s?[0-9][0-9,.]*/gi),
    ]
      .map((match) => ({ match, index: match.index }))
      .sort((a, b) => a.index - b.index);

    for (const currencyHit of currencyHits) {
      const window = snippetAround(
        haystack,
        currencyHit.index,
        currencyHit.match[0].length,
      );

      // Reuse the yearly plausibility floor only as a sanity bound — it is
      // the loosest of the five and keeps out version numbers and counts.
      const amounts = parseAmounts(window).filter((a) => a >= 1_000);

      // The figure carries a currency by construction here, so the only
      // question left is whether the sentence is a metric rather than pay.
      if (amounts.length > 0 && looksLikePay(window, true)) {
        const currency = detectCurrency(window) ?? currencyFromPaySentences(haystack);
        // Whole currency units; see the note at the other site.
        const min = Math.round(Math.min(...amounts));
        const max = Math.round(Math.max(...amounts));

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
