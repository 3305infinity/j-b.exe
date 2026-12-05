import {
  allMatches,
  evidenceFor,
  firstMatch,
} from "@/server/intelligence/extract/support";
import {
  unknownField,
  type EligibilityCriteria,
  type Evidence,
} from "@/server/intelligence/types";

/**
 * Eligibility extraction.
 *
 * This is where inventing a value does the most damage: a fabricated "2027
 * batch only" hides a job from everyone else, and a fabricated CGPA cut-off
 * tells a qualified student not to bother. So every pattern here requires the
 * employer to have said something explicit, and anything unmatched stays
 * NULL rather than defaulting.
 */

const CURRENT_YEAR = 2026;
const PLAUSIBLE_BATCH_MIN = CURRENT_YEAR - 8;
const PLAUSIBLE_BATCH_MAX = CURRENT_YEAR + 8;

/* -------------------------------------------------------------------------- */
/*                              Graduation batch                              */
/* -------------------------------------------------------------------------- */

/**
 * Only fires near an explicit batch/graduation word.
 *
 * A bare "2027" in a description is far more likely to be a copyright line,
 * a conference date or a founding year than an eligibility rule.
 */
const BATCH_CONTEXT =
  /\b(batch(?:es)?|graduat\w*|passing out|pass[\s-]?out|class of|year of passing|yop)\b/i;

const YEAR_TOKEN = /\b(20\d{2})\b/g;
const YEAR_RANGE = /\b(20\d{2})\s*(?:-|–|—|to|and)\s*(20\d{2})\b/;

export function extractGradBatches(text: string): Evidence<number[]> {
  if (!text) return unknownField<number[]>();

  // Scan line by line so the batch context and the year must co-occur.
  const lines = text.split("\n");
  let offset = 0;

  for (const line of lines) {
    const lineStart = offset;
    offset += line.length + 1;

    if (!BATCH_CONTEXT.test(line)) continue;

    const range = YEAR_RANGE.exec(line);
    if (range) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (
        from >= PLAUSIBLE_BATCH_MIN &&
        to <= PLAUSIBLE_BATCH_MAX &&
        to >= from &&
        to - from <= 8
      ) {
        const years: number[] = [];
        for (let y = from; y <= to; y++) years.push(y);
        return evidenceFor({
          value: years,
          text,
          index: lineStart + range.index,
          matchLength: range[0].length,
          confidence: 0.9,
          method: "pattern",
          note: "Graduation years stated as a range",
        });
      }
    }

    const years = allMatches(line, YEAR_TOKEN)
      .map((m) => Number(m[1]))
      .filter((y) => y >= PLAUSIBLE_BATCH_MIN && y <= PLAUSIBLE_BATCH_MAX);

    const unique = [...new Set(years)].sort();
    if (unique.length > 0) {
      const index = lineStart + line.indexOf(String(unique[0]));
      return evidenceFor({
        value: unique,
        text,
        index,
        matchLength: 4,
        confidence: unique.length <= 4 ? 0.85 : 0.6,
        method: "pattern",
        note:
          unique.length > 4
            ? "Several years found on one line; may include non-eligibility dates"
            : "Graduation years stated alongside a batch keyword",
      });
    }
  }

  return unknownField<number[]>(
    "pattern",
    "No graduation batch stated. Most ATS postings do not state one.",
  );
}

/* -------------------------------------------------------------------------- */
/*                                    CGPA                                    */
/* -------------------------------------------------------------------------- */

/**
 * Matches "CGPA of 7.5", "minimum 8 CGPA", "7.0/10 GPA", "60% marks".
 * Percentages are converted to a 10-point scale and flagged in the note.
 */
const CGPA_PATTERNS: { pattern: RegExp; group: number; isPercent?: boolean }[] = [
  { pattern: /\b(?:min(?:imum)?|at least|above|over)\s*(?:of\s*)?(\d{1,2}(?:\.\d{1,2})?)\s*(?:\+\s*)?(?:cgpa|gpa)\b/i, group: 1 },
  { pattern: /\b(?:cgpa|gpa)\s*(?:of|:|≥|>=|above|at least|min(?:imum)?)?\s*(\d{1,2}(?:\.\d{1,2})?)\b/i, group: 1 },
  { pattern: /\b(\d{1,2}(?:\.\d{1,2})?)\s*(?:\/\s*10)?\s*(?:cgpa|gpa)\b/i, group: 1 },
  { pattern: /\b(?:min(?:imum)?|at least|above)\s*(\d{2})\s*%/i, group: 1, isPercent: true },
  { pattern: /\b(\d{2})\s*%\s*(?:marks|aggregate|throughout)/i, group: 1, isPercent: true },
];

export function extractMinCgpa(text: string): Evidence<number> {
  if (!text) return unknownField<number>();

  for (const { pattern, group, isPercent } of CGPA_PATTERNS) {
    const found = firstMatch(text, pattern);
    if (!found) continue;

    const raw = Number(found.match[group]);
    if (!Number.isFinite(raw)) continue;

    const value = isPercent ? Number((raw / 10).toFixed(2)) : raw;

    // A CGPA outside 0–10 is a misparse, not a requirement.
    if (value <= 0 || value > 10) continue;

    return evidenceFor({
      value,
      text,
      index: found.index,
      matchLength: found.match[0].length,
      confidence: isPercent ? 0.7 : 0.88,
      method: "pattern",
      note: isPercent
        ? `Stated as ${raw}%; converted to a 10-point scale`
        : "Minimum CGPA stated explicitly",
    });
  }

  return unknownField<number>("pattern", "No CGPA requirement stated");
}

/* -------------------------------------------------------------------------- */
/*                                  Backlogs                                  */
/* -------------------------------------------------------------------------- */

const NO_BACKLOG =
  /\b(no|zero|nil|without any)\s+(?:active\s+|current\s+|standing\s+)?backlogs?\b/i;
const BACKLOG_LIMIT =
  /\b(?:max(?:imum)?|no more than|at most|up to)\s*(\d)\s*(?:active\s+)?backlogs?\b/i;
const BACKLOGS_ALLOWED =
  /\bbacklogs?\s+(?:are\s+)?(?:allowed|acceptable|permitted|ok)\b/i;

export function extractMaxBacklogs(text: string): Evidence<number> {
  if (!text) return unknownField<number>();

  const none = firstMatch(text, NO_BACKLOG);
  if (none) {
    return evidenceFor({
      value: 0,
      text,
      index: none.index,
      matchLength: none.match[0].length,
      confidence: 0.92,
      method: "pattern",
      note: "No backlogs permitted",
    });
  }

  const limited = firstMatch(text, BACKLOG_LIMIT);
  if (limited) {
    return evidenceFor({
      value: Number(limited.match[1]),
      text,
      index: limited.index,
      matchLength: limited.match[0].length,
      confidence: 0.88,
      method: "pattern",
      note: "Maximum backlogs stated",
    });
  }

  const allowed = firstMatch(text, BACKLOGS_ALLOWED);
  if (allowed) {
    // Explicitly permitted, but no number given — the limit is unknown, not
    // unlimited. Recording a number here would be an invention.
    return {
      value: null,
      snippet: allowed.match[0],
      offset: allowed.index,
      confidence: 0.5,
      method: "pattern",
      assertion: "explicit",
      note: "Backlogs are allowed but no limit was stated",
    };
  }

  return unknownField<number>("pattern", "No backlog requirement stated");
}

/* -------------------------------------------------------------------------- */
/*                             Degree and branch                              */
/* -------------------------------------------------------------------------- */

const DEGREE_TERMS: { canonical: string; pattern: RegExp }[] = [
  { canonical: "B.Tech", pattern: /\b(b\.?\s?tech|bachelor of technology)\b/i },
  // Deliberately NOT case-insensitive for the abbreviation: `b\.?\s?e\.?`
  // with an /i flag matches the English word "be", so "must be able to
  // travel" was registering as a B.E. degree requirement. Requiring uppercase
  // letters for the abbreviation fixes that; the spelled-out form is matched
  // separately and can be any case.
  {
    canonical: "B.E.",
    pattern: /\bB\.?\s?E\.?\b|\b[Bb]achelor of [Ee]ngineering\b/,
  },
  { canonical: "BCA", pattern: /\bbca\b/i },
  { canonical: "B.Sc", pattern: /\b(b\.?\s?sc|bachelor of science)\b/i },
  { canonical: "M.Tech", pattern: /\b(m\.?\s?tech|master of technology)\b/i },
  { canonical: "MCA", pattern: /\bmca\b/i },
  { canonical: "MBA", pattern: /\bmba\b/i },
  { canonical: "M.Sc", pattern: /\b(m\.?\s?sc|master of science)\b/i },
  { canonical: "PhD", pattern: /\b(ph\.?\s?d|doctorate)\b/i },
  { canonical: "B.Des", pattern: /\b(b\.?\s?des|bachelor of design)\b/i },
];

const BRANCH_TERMS: { canonical: string; pattern: RegExp }[] = [
  { canonical: "CSE", pattern: /\b(cse|computer science(?:\s+(?:and|&)\s+engineering)?)\b/i },
  { canonical: "IT", pattern: /\b(information technology)\b/i },
  { canonical: "ECE", pattern: /\b(ece|electronics(?:\s+(?:and|&)\s+communication)?)\b/i },
  { canonical: "EEE", pattern: /\b(eee|electrical(?:\s+(?:and|&)\s+electronics)?)\b/i },
  { canonical: "Mechanical", pattern: /\bmechanical\b/i },
  { canonical: "Civil", pattern: /\bcivil engineering\b/i },
  { canonical: "Data Science", pattern: /\bdata science\b/i },
];

/**
 * Degree requirements only count inside a sentence that frames them as a
 * requirement. "Our founders met during their B.Tech" is not an eligibility
 * rule.
 */
const DEGREE_CONTEXT =
  /\b(degree|qualificat\w*|pursuing|enrolled|studying|graduat\w*|candidates?|students?|must (?:have|hold|be)|require\w*|eligib\w*|bachelor|master|background in|what you(?:'|’)?ll need|what you need|looking for)\b/i;

const ANY_BRANCH =
  /\b(any (?:branch|stream|discipline|specialisation|specialization)|all branches|open to all)\b/i;

function extractTerms(
  text: string,
  terms: { canonical: string; pattern: RegExp }[],
  requireContext: boolean,
): { values: string[]; index: number } {
  const found: string[] = [];
  let firstIndex = -1;

  const lines = text.split("\n");
  let offset = 0;

  /**
   * The heading currently in force.
   *
   * A bullet inherits its heading's context: under "Eligibility:", the line
   * "- B.Tech in CSE" is a requirement even though the bullet alone contains
   * no requirement word. Tracking the heading rather than a fixed lookback
   * window means a long list works the same as a short one, and the context
   * stops at the next heading instead of bleeding into an unrelated section.
   */
  let heading = "";

  for (const line of lines) {
    const lineStart = offset;
    offset += line.length + 1;

    const trimmed = line.trim();
    const isBullet = /^([•▪◦‣*\-–—]|\d+[.)])\s/.test(trimmed);

    if (!isBullet && trimmed.length > 0 && trimmed.length <= 80) {
      // A short non-bullet line is a heading, and replaces the previous one.
      heading = trimmed;
    }

    const context = `${heading} ${line}`;
    if (requireContext && !DEGREE_CONTEXT.test(context)) continue;

    for (const term of terms) {
      if (found.includes(term.canonical)) continue;
      const match = term.pattern.exec(line);
      if (!match) continue;

      found.push(term.canonical);
      if (firstIndex === -1) firstIndex = lineStart + match.index;
    }
  }

  return { values: found, index: firstIndex };
}

export function extractDegrees(text: string): Evidence<string[]> {
  if (!text) return unknownField<string[]>();

  const { values, index } = extractTerms(text, DEGREE_TERMS, true);
  if (values.length === 0) {
    return unknownField<string[]>("pattern", "No degree requirement stated");
  }

  return evidenceFor({
    value: values,
    text,
    index,
    confidence: 0.8,
    method: "pattern",
    note: "Degrees named in a requirement sentence",
  });
}

export function extractBranches(text: string): Evidence<string[]> {
  if (!text) return unknownField<string[]>();

  const any = firstMatch(text, ANY_BRANCH);
  if (any) {
    return evidenceFor({
      value: ["Any"],
      text,
      index: any.index,
      matchLength: any.match[0].length,
      confidence: 0.9,
      method: "pattern",
      note: "Open to all branches",
    });
  }

  const { values, index } = extractTerms(text, BRANCH_TERMS, true);
  if (values.length === 0) {
    return unknownField<string[]>("pattern", "No branch requirement stated");
  }

  return evidenceFor({
    value: values,
    text,
    index,
    confidence: 0.75,
    method: "pattern",
    note: "Branches named in a requirement sentence",
  });
}

/* -------------------------------------------------------------------------- */
/*                                 Experience                                 */
/* -------------------------------------------------------------------------- */

const EXPERIENCE_RANGE =
  /\b(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*(?:\+\s*)?years?\b(?:\s+of)?(?:\s+(?:relevant|professional|industry|work))?\s*experience/i;
const EXPERIENCE_MIN =
  /\b(?:min(?:imum)?|at least|over|more than|)\s*(\d{1,2})\s*\+?\s*years?\b(?:\s+of)?(?:\s+(?:relevant|professional|industry|work))?\s*experience/i;
const NO_EXPERIENCE =
  /\b(no (?:prior |previous |work )?experience (?:required|needed|necessary)|freshers?(?:\s+(?:are\s+)?(?:welcome|eligible|can apply))?|0\s*(?:-|to)\s*1\s*years?)\b/i;

export function extractExperience(text: string): {
  min: Evidence<number>;
  max: Evidence<number>;
} {
  if (!text) {
    return { min: unknownField<number>(), max: unknownField<number>() };
  }

  const range = firstMatch(text, EXPERIENCE_RANGE);
  if (range) {
    const min = Number(range.match[1]);
    const max = Number(range.match[2]);
    if (Number.isFinite(min) && Number.isFinite(max) && max >= min && max <= 40) {
      return {
        min: evidenceFor({
          value: min,
          text,
          index: range.index,
          matchLength: range.match[0].length,
          confidence: 0.9,
          method: "pattern",
          note: "Experience range stated",
        }),
        max: evidenceFor({
          value: max,
          text,
          index: range.index,
          matchLength: range.match[0].length,
          confidence: 0.9,
          method: "pattern",
          note: "Experience range stated",
        }),
      };
    }
  }

  const none = firstMatch(text, NO_EXPERIENCE);
  if (none) {
    return {
      min: evidenceFor({
        value: 0,
        text,
        index: none.index,
        matchLength: none.match[0].length,
        confidence: 0.85,
        method: "pattern",
        note: "Open to candidates with no experience",
      }),
      max: unknownField<number>("pattern", "No upper bound stated"),
    };
  }

  const min = firstMatch(text, EXPERIENCE_MIN);
  if (min) {
    const years = Number(min.match[1]);
    if (Number.isFinite(years) && years <= 40) {
      return {
        min: evidenceFor({
          value: years,
          text,
          index: min.index,
          matchLength: min.match[0].length,
          confidence: 0.85,
          method: "pattern",
          note: "Minimum years of experience stated",
        }),
        max: unknownField<number>("pattern", "No upper bound stated"),
      };
    }
  }

  return {
    min: unknownField<number>("pattern", "No experience requirement stated"),
    max: unknownField<number>("pattern", "No experience requirement stated"),
  };
}

/* -------------------------------------------------------------------------- */

export function extractEligibility(text: string): EligibilityCriteria {
  const experience = extractExperience(text);

  return {
    gradBatches: extractGradBatches(text),
    minCgpa: extractMinCgpa(text),
    maxBacklogs: extractMaxBacklogs(text),
    degrees: extractDegrees(text),
    branches: extractBranches(text),
    minExperienceYears: experience.min,
    maxExperienceYears: experience.max,
  };
}
