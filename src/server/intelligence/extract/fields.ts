import {
  bulletPoints,
  evidenceFor,
  firstMatch,
  sectionText,
  type Section,
} from "@/server/intelligence/extract/support";
import { unknownField, type Evidence } from "@/server/intelligence/types";

/**
 * The remaining scalar fields: duration, deadline, documents, work mode,
 * employment type, responsibilities and qualifications.
 *
 * Same rule as everywhere else in this layer — a field the employer did not
 * state stays null. In particular, a missing deadline is left null rather
 * than being filled with "30 days from posting", which would be a fabricated
 * date that students would plan around.
 */

/* -------------------------------------------------------------------------- */
/*                            Internship duration                             */
/* -------------------------------------------------------------------------- */

const DURATION_PATTERNS: { pattern: RegExp; unit: "month" | "week" }[] = [
  { pattern: /\b(?:duration|length|period)\s*:?\s*(?:of\s*)?(\d{1,2})\s*months?\b/i, unit: "month" },
  { pattern: /\b(\d{1,2})\s*[-–]\s*(?:month|months)\s+(?:internship|programme|program|placement|contract)\b/i, unit: "month" },
  { pattern: /\b(?:internship|programme|program|placement|contract)\s+(?:of|for|lasting)\s+(\d{1,2})\s*months?\b/i, unit: "month" },
  { pattern: /\b(\d{1,2})\s*months?\s+(?:internship|programme|program|placement|contract)\b/i, unit: "month" },
  { pattern: /\b(?:duration|length)\s*:?\s*(?:of\s*)?(\d{1,2})\s*weeks?\b/i, unit: "week" },
  { pattern: /\b(\d{1,2})\s*weeks?\s+(?:internship|programme|program)\b/i, unit: "week" },
];

export function extractDuration(text: string): Evidence<number> {
  if (!text) return unknownField<number>();

  for (const { pattern, unit } of DURATION_PATTERNS) {
    const found = firstMatch(text, pattern);
    if (!found) continue;

    const raw = Number(found.match[1]);
    if (!Number.isFinite(raw) || raw <= 0) continue;

    const months = unit === "week" ? Number((raw / 4.33).toFixed(1)) : raw;
    // Beyond three years it is not an internship duration.
    if (months > 36) continue;

    return evidenceFor({
      value: months,
      text,
      index: found.index,
      matchLength: found.match[0].length,
      confidence: unit === "week" ? 0.75 : 0.85,
      method: "pattern",
      note:
        unit === "week"
          ? `Stated as ${raw} weeks; converted to months`
          : "Duration stated in months",
    });
  }

  return unknownField<number>("pattern", "No duration stated");
}

/* -------------------------------------------------------------------------- */
/*                             Application deadline                           */
/* -------------------------------------------------------------------------- */

const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

const DEADLINE_CONTEXT =
  /\b(deadline|last date|apply (?:by|before)|applications? close|closing date|submit(?:ted)? by|cut[\s-]?off date|registration closes)\b/i;

const DATE_PATTERNS: RegExp[] = [
  new RegExp(`\\b(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s+(${MONTHS})\\s*,?\\s*(\\d{4})\\b`, "i"),
  new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2})\\s*(?:st|nd|rd|th)?\\s*,?\\s*(\\d{4})\\b`, "i"),
  /\b(\d{4})-(\d{2})-(\d{2})\b/,
  /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/,
];

const MONTH_INDEX: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

function monthFrom(token: string): number | null {
  const key = token.slice(0, 3).toLowerCase();
  return MONTH_INDEX[key] ?? null;
}

/**
 * Only reads a date from a line that also says "deadline" (or similar).
 *
 * Job descriptions are full of dates — start dates, founding years, event
 * dates. Without the context requirement this would routinely invent a
 * closing date, which is among the most harmful fields to get wrong.
 */
export function extractDeadline(text: string): Evidence<string> {
  if (!text) return unknownField<string>();

  const lines = text.split("\n");
  let offset = 0;

  for (const line of lines) {
    const lineStart = offset;
    offset += line.length + 1;

    if (!DEADLINE_CONTEXT.test(line)) continue;

    for (const pattern of DATE_PATTERNS) {
      const match = pattern.exec(line);
      if (!match) continue;

      let iso: string | null = null;

      if (pattern.source.startsWith("\\b(\\d{4})-")) {
        iso = `${match[1]}-${match[2]}-${match[3]}`;
      } else if (pattern.source.includes("\\/")) {
        // Ambiguous d/m vs m/d. Only accept when the first number cannot be
        // a month, so no date is invented from a guess about locale.
        const first = Number(match[1]);
        const second = Number(match[2]);
        if (first > 12 && second <= 12) {
          iso = `${match[3]}-${String(second).padStart(2, "0")}-${String(first).padStart(2, "0")}`;
        } else {
          continue;
        }
      } else {
        const dayFirst = /^\\b\(\\d\{1,2\}\)/.test(pattern.source);
        const day = Number(dayFirst ? match[1] : match[2]);
        const month = monthFrom(dayFirst ? match[2] : match[1]);
        const year = Number(match[3]);
        if (month === null || !Number.isFinite(day) || !Number.isFinite(year)) {
          continue;
        }
        iso = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }

      if (!iso) continue;

      const parsed = Date.parse(`${iso}T23:59:59Z`);
      if (Number.isNaN(parsed)) continue;

      const year = new Date(parsed).getUTCFullYear();
      if (year < 2020 || year > 2100) continue;

      return evidenceFor({
        value: new Date(parsed).toISOString(),
        text,
        index: lineStart + match.index,
        matchLength: match[0].length,
        confidence: 0.85,
        method: "pattern",
        note: "Date found on a line that names a deadline",
      });
    }
  }

  return unknownField<string>(
    "pattern",
    "No application deadline stated. Most ATS postings do not have one.",
  );
}

/* -------------------------------------------------------------------------- */
/*                             Required documents                             */
/* -------------------------------------------------------------------------- */

const DOCUMENT_TERMS: { canonical: string; pattern: RegExp }[] = [
  { canonical: "Resume/CV", pattern: /\b(resume|cv|curriculum vitae)\b/i },
  { canonical: "Cover letter", pattern: /\bcover letter\b/i },
  { canonical: "Portfolio", pattern: /\bportfolio\b/i },
  { canonical: "GitHub profile", pattern: /\bgithub( profile| link)?\b/i },
  { canonical: "LinkedIn profile", pattern: /\blinkedin( profile| url)?\b/i },
  { canonical: "Transcript", pattern: /\b(transcripts?|marksheets?|grade sheet)\b/i },
  { canonical: "References", pattern: /\b(references?|recommendation letters?|letters? of recommendation)\b/i },
  { canonical: "Statement of purpose", pattern: /\b(statement of purpose|sop|personal statement|motivation letter)\b/i },
  { canonical: "Writing sample", pattern: /\bwriting samples?\b/i },
  { canonical: "Code sample", pattern: /\b(code samples?|take[\s-]?home)\b/i },
];

const DOCUMENT_CONTEXT =
  /\b(submit|send|attach|upload|include|provide|share|apply with|required documents?|application (?:requires|materials))\b/i;

export function extractDocuments(
  text: string,
  sections: Section[],
): Evidence<string[]> {
  if (!text) return unknownField<string[]>();

  const documentSection = sectionText(sections, ["documents"]);
  const scope = documentSection || text;
  const requireContext = documentSection.length === 0;

  const found: string[] = [];
  let firstIndex = -1;

  const lines = scope.split("\n");
  let offset = 0;

  for (const line of lines) {
    const lineStart = offset;
    offset += line.length + 1;

    if (requireContext && !DOCUMENT_CONTEXT.test(line)) continue;

    for (const term of DOCUMENT_TERMS) {
      if (found.includes(term.canonical)) continue;
      const match = term.pattern.exec(line);
      if (!match) continue;

      found.push(term.canonical);
      if (firstIndex === -1) firstIndex = lineStart + match.index;
    }
  }

  if (found.length === 0) {
    return unknownField<string[]>("pattern", "No required documents stated");
  }

  return evidenceFor({
    value: found,
    text: scope,
    index: firstIndex,
    confidence: documentSection ? 0.85 : 0.65,
    method: "pattern",
    note: documentSection
      ? "Listed in an application-materials section"
      : "Mentioned alongside a submission verb",
  });
}

/* -------------------------------------------------------------------------- */
/*                          Work mode & employment type                       */
/* -------------------------------------------------------------------------- */

const MODE_PATTERNS: [("REMOTE" | "HYBRID" | "ONSITE"), RegExp][] = [
  ["HYBRID", /\bhybrid\b/i],
  ["REMOTE", /\b(fully remote|100% remote|remote[\s-]first|work from home|wfh|remote)\b/i],
  ["ONSITE", /\b(on[\s-]?site|in[\s-]?office|in[\s-]?person|office[\s-]based)\b/i],
];

export function extractWorkMode(
  text: string,
  sourceMode?: string | null,
): Evidence<"REMOTE" | "HYBRID" | "ONSITE"> {
  if (sourceMode && sourceMode !== "UNKNOWN") {
    return {
      value: sourceMode as "REMOTE" | "HYBRID" | "ONSITE",
      snippet: null,
      offset: null,
      confidence: 0.9,
      method: "source-field",
      assertion: "explicit",
      note: "Supplied by the source API",
    };
  }

  if (!text) return unknownField<"REMOTE" | "HYBRID" | "ONSITE">();

  for (const [mode, pattern] of MODE_PATTERNS) {
    const found = firstMatch(text, pattern);
    if (!found) continue;

    return evidenceFor({
      value: mode,
      text,
      index: found.index,
      matchLength: found.match[0].length,
      confidence: 0.8,
      method: "pattern",
      note: "Work mode stated in the description",
    });
  }

  return unknownField<"REMOTE" | "HYBRID" | "ONSITE">(
    "pattern",
    "Work mode not stated",
  );
}

const EMPLOYMENT_PATTERNS: [string, RegExp][] = [
  ["Internship", /\b(intern(ship)?|trainee|industrial training)\b/i],
  ["Part-time", /\b(part[\s-]?time|contract|freelance|temporary)\b/i],
  ["Full-time", /\b(full[\s-]?time|permanent|regular)\b/i],
];

export function extractEmploymentType(
  text: string,
  sourceType?: string | null,
): Evidence<string> {
  if (sourceType) {
    return {
      value: sourceType,
      snippet: null,
      offset: null,
      confidence: 0.9,
      method: "source-field",
      assertion: "explicit",
      note: "Supplied by the source API",
    };
  }

  if (!text) return unknownField<string>();

  for (const [type, pattern] of EMPLOYMENT_PATTERNS) {
    const found = firstMatch(text, pattern);
    if (!found) continue;

    return evidenceFor({
      value: type,
      text,
      index: found.index,
      matchLength: found.match[0].length,
      confidence: 0.75,
      method: "pattern",
      note: "Employment type stated in the description",
    });
  }

  return unknownField<string>("pattern", "Employment type not stated");
}

/* -------------------------------------------------------------------------- */
/*                      Responsibilities & qualifications                     */
/* -------------------------------------------------------------------------- */

export function extractResponsibilities(
  sections: Section[],
): Evidence<string[]> {
  const body = sectionText(sections, ["responsibilities"]);
  if (!body) {
    return unknownField<string[]>(
      "pattern",
      "No responsibilities section found",
    );
  }

  const bullets = bulletPoints(body, 15);
  if (bullets.length === 0) {
    return unknownField<string[]>(
      "pattern",
      "Responsibilities section found but no list items in it",
    );
  }

  return {
    value: bullets,
    snippet: bullets.slice(0, 2).join(" · ").slice(0, 240),
    offset: sections.find((s) => s.kind === "responsibilities")?.offset ?? null,
    confidence: 0.85,
    method: "pattern",
    assertion: "explicit",
    note: `${bullets.length} items from the responsibilities section`,
  };
}

export function extractQualifications(
  sections: Section[],
): Evidence<string[]> {
  const body = sectionText(sections, ["requirements", "qualifications"]);
  if (!body) {
    return unknownField<string[]>(
      "pattern",
      "No requirements or qualifications section found",
    );
  }

  const bullets = bulletPoints(body, 15);
  if (bullets.length === 0) {
    return unknownField<string[]>(
      "pattern",
      "Qualifications section found but no list items in it",
    );
  }

  return {
    value: bullets,
    snippet: bullets.slice(0, 2).join(" · ").slice(0, 240),
    offset:
      sections.find(
        (s) => s.kind === "requirements" || s.kind === "qualifications",
      )?.offset ?? null,
    confidence: 0.85,
    method: "pattern",
    assertion: "explicit",
    note: `${bullets.length} items from the qualifications section`,
  };
}
