import type { Assertion, Evidence, ExtractionMethod } from "@/server/intelligence/types";

/**
 * Shared machinery for evidence-bearing extraction.
 *
 * Every extractor goes through `evidenceFor`, which captures the sentence a
 * match came from. That snippet is what makes a value auditable: a reader can
 * see the employer's own words rather than taking our parse on faith.
 */

const MAX_SNIPPET = 240;

/** The sentence (or line) containing `index`, trimmed to a readable length. */
export function snippetAround(text: string, index: number, length = 0): string {
  if (index < 0) return "";

  // Prefer line boundaries: job descriptions are mostly bullet lists, where
  // a line is a more meaningful unit than a sentence.
  let start = text.lastIndexOf("\n", index);
  let end = text.indexOf("\n", index + length);

  start = start === -1 ? 0 : start + 1;
  end = end === -1 ? text.length : end;

  // A very long line is prose; fall back to sentence boundaries.
  if (end - start > MAX_SNIPPET) {
    const sentenceStart = Math.max(
      text.lastIndexOf(". ", index),
      text.lastIndexOf("! ", index),
      text.lastIndexOf("? ", index),
      start - 1,
    );
    const sentenceEnd = (() => {
      const candidates = [
        text.indexOf(". ", index + length),
        text.indexOf("\n", index + length),
      ].filter((i) => i !== -1);
      return candidates.length > 0 ? Math.min(...candidates) + 1 : end;
    })();

    start = sentenceStart + (sentenceStart === start - 1 ? 1 : 2);
    end = Math.min(sentenceEnd, start + MAX_SNIPPET);
  }

  return text.slice(start, Math.min(end, start + MAX_SNIPPET)).trim();
}

export function evidenceFor<T>(options: {
  value: T | null;
  text: string;
  index: number;
  matchLength?: number;
  confidence: number;
  method: ExtractionMethod;
  assertion?: Assertion;
  note?: string;
}): Evidence<T> {
  const {
    value,
    text,
    index,
    matchLength = 0,
    confidence,
    method,
    assertion = "explicit",
    note,
  } = options;

  return {
    value,
    snippet: index >= 0 ? snippetAround(text, index, matchLength) : null,
    offset: index >= 0 ? index : null,
    confidence,
    method,
    assertion,
    note,
  };
}

/** Evidence for a value that came from the source's structured fields. */
export function fromSourceField<T>(
  value: T | null,
  note: string,
  confidence = 0.95,
): Evidence<T> {
  return {
    value,
    snippet: null,
    offset: null,
    confidence: value === null ? 0 : confidence,
    method: "source-field",
    assertion: "explicit",
    note,
  };
}

/** Runs a regex and returns the first match with its index, or null. */
export function firstMatch(
  text: string,
  pattern: RegExp,
): { match: RegExpExecArray; index: number } | null {
  const re = new RegExp(pattern.source, pattern.flags.replace(/g/g, "") + "");
  const match = re.exec(text);
  return match ? { match, index: match.index } : null;
}

/** Runs a global regex and returns every match. */
export function allMatches(text: string, pattern: RegExp): RegExpExecArray[] {
  const re = new RegExp(
    pattern.source,
    pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g",
  );
  const out: RegExpExecArray[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    out.push(match);
    if (match.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/*                              Section splitting                             */
/* -------------------------------------------------------------------------- */

export type SectionKind =
  | "responsibilities"
  | "requirements"
  | "preferred"
  | "qualifications"
  | "benefits"
  | "documents"
  | "about"
  | "other";

export interface Section {
  kind: SectionKind;
  heading: string;
  body: string;
  /** Offset of `body` within the full description. */
  offset: number;
}

/**
 * Heading patterns, most specific first.
 *
 * "preferred" must be tested before "requirements", because
 * "Preferred Qualifications" contains "qualifications" and would otherwise be
 * filed as a hard requirement — which is exactly the mistake that turns a
 * nice-to-have into a disqualifier.
 */
const HEADING_PATTERNS: [SectionKind, RegExp][] = [
  ["preferred", /^(preferred|nice[\s-]?to[\s-]?have|bonus|good[\s-]?to[\s-]?have|desirable|plus(es)?|optional|we'?d love|advantage)/i],
  ["documents", /^(documents?|what to (submit|apply with)|application (requirements|materials|checklist)|to apply|how to apply)/i],
  ["responsibilities", /^(responsibilit|what you'?ll do|what you will do|the role|your role|day[\s-]?to[\s-]?day|duties|key tasks|about the role|role overview)/i],
  // "What you need" / "What you'll bring" are the most common requirement
  // headings on real ATS postings. Missing them silently demotes genuine
  // requirements to "preferred", which understates what the employer asks for.
  ["requirements", /^(requirements?|required|must[\s-]?have|minimum (qualifications|requirements)|eligibility|who (can apply|we'?re looking for)|what we'?re looking for|basic qualifications|what you'?(ll)? ?need|what you need|what we need|what you'?(ll)? ?bring|you (will )?(have|bring)|we'?re looking for)/i],
  ["qualifications", /^(qualifications?|skills?|experience|your profile|about you|candidate profile|skills? (and|&) experience)/i],
  ["benefits", /^(benefits?|perks?|what (we offer|you'?ll get)|compensation|why join)/i],
  ["about", /^(about (us|the company|the team)|company|who we are)/i],
];

function classifyHeading(line: string): SectionKind | null {
  const cleaned = line.replace(/[#*_:•\-–—]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned || cleaned.length > 80) return null;

  for (const [kind, pattern] of HEADING_PATTERNS) {
    if (pattern.test(cleaned)) return kind;
  }
  return null;
}

/**
 * A line is a heading if it is short, not a bullet, and either ends with a
 * colon or is followed by list content.
 */
function looksLikeHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (/^[•\-*]\s/.test(trimmed)) return false;
  return (
    trimmed.endsWith(":") ||
    /^#{1,6}\s/.test(trimmed) ||
    (trimmed === trimmed.toUpperCase() && trimmed.length > 3) ||
    /^[A-Z][A-Za-z'’\s&/]{2,60}$/.test(trimmed)
  );
}

/** Splits a description into labelled sections. */
export function splitSections(text: string): Section[] {
  const lines = text.split("\n");
  const sections: Section[] = [];

  let current: { kind: SectionKind; heading: string; lines: string[]; offset: number } | null =
    null;
  let offset = 0;

  for (const line of lines) {
    const lineStart = offset;
    offset += line.length + 1;

    if (looksLikeHeading(line)) {
      const kind = classifyHeading(line);
      if (kind) {
        if (current) {
          sections.push({
            kind: current.kind,
            heading: current.heading,
            body: current.lines.join("\n").trim(),
            offset: current.offset,
          });
        }
        current = { kind, heading: line.trim(), lines: [], offset: lineStart };
        continue;
      }
    }

    if (current) current.lines.push(line);
  }

  if (current) {
    sections.push({
      kind: current.kind,
      heading: current.heading,
      body: current.lines.join("\n").trim(),
      offset: current.offset,
    });
  }

  return sections.filter((s) => s.body.length > 0);
}

/** Concatenated body of every section of the given kinds. */
export function sectionText(sections: Section[], kinds: SectionKind[]): string {
  return sections
    .filter((s) => kinds.includes(s.kind))
    .map((s) => s.body)
    .join("\n");
}

/** Bullet points in a block of text, cleaned up. */
export function bulletPoints(text: string, limit = 20): string[] {
  const lines = text.split("\n");
  const bullets: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const isBullet = /^([•▪◦‣*\-–—]|\d+[.)])\s+/.test(trimmed);
    if (!isBullet) continue;

    const cleaned = trimmed
      .replace(/^([•▪◦‣*\-–—]|\d+[.)])\s+/, "")
      .replace(/\s+/g, " ")
      .trim();

    if (cleaned.length >= 3 && cleaned.length <= 400) bullets.push(cleaned);
    if (bullets.length >= limit) break;
  }

  return bullets;
}

/** Mean of the confidences of populated fields. 0 when nothing was found. */
export function meanConfidence(fields: Evidence<unknown>[]): number {
  const populated = fields.filter((f) => f.value !== null);
  if (populated.length === 0) return 0;
  const total = populated.reduce((sum, f) => sum + f.confidence, 0);
  return Number((total / populated.length).toFixed(3));
}
