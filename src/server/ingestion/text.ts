/**
 * Shared text helpers for connectors and normalisation.
 *
 * Nothing here infers meaning — these only reshape text the source gave us.
 */

/** Strip tags and collapse whitespace, preserving paragraph breaks. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Windows-1252's own characters, mapped back to the byte each one is.
 *
 * Only the 0x80–0x9F range needs a table: every other cp1252 byte has
 * the same value as its codepoint.
 */
const CP1252_TO_BYTE: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85,
  0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a,
  0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92,
  0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c,
  0x017e: 0x9e, 0x0178: 0x9f,
};

/** The lead bytes of a UTF-8 sequence, as cp1252 renders them. */
const MOJIBAKE_SUSPECT = /[ÂÃâï]/;

/**
 * Text that was encoded UTF-8 and decoded as Windows-1252, put back.
 *
 * `FresherFlow/India-Jobs-Internships` publishes pay as `â‚¹25,000`:
 * the three bytes of `₹` (E2 82 B9) read one at a time through cp1252.
 * Storing that shows the reader mojibake where a salary should be, and
 * the brief forbids inventing the figure instead — so it is repaired.
 *
 * The transform is only *attempted* when the text contains a character
 * that a UTF-8 lead byte would have produced, and it is only *kept* when
 * the reconstructed bytes decode as strict UTF-8. That second condition
 * is the real guard: genuine text like `naïve` trips the suspect pattern
 * but does not survive a fatal decode, so it comes back untouched. Text
 * containing a character cp1252 cannot represent was never mojibake in
 * the first place, and returns early.
 */
export function repairMojibake(text: string): string {
  if (!MOJIBAKE_SUSPECT.test(text)) return text;

  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code <= 0xff) bytes.push(code);
    else if (CP1252_TO_BYTE[code] !== undefined) bytes.push(CP1252_TO_BYTE[code]!);
    else return text;
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(bytes),
    );
  } catch {
    return text;
  }
}

/** Board identifiers are lowercase alphanumeric with dashes/underscores. */
export function slugLike(value: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,98}[a-z0-9]$/i.test(value.trim());
}

/** URL-safe slug from arbitrary text. */
export function slugify(value: string, maxLength = 120): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
}

/** Two-letter mark used when a company has no logo. */
export function companyMark(company: string): string {
  const words = company
    .replace(/[^A-Za-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return "??";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * Normalises a company name for cross-source matching: lowercased, with
 * legal suffixes and punctuation removed. "Acme, Inc." and "ACME Inc"
 * collapse to the same key.
 */
export function companyKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(
      /\b(inc|incorporated|llc|ltd|limited|corp|corporation|gmbh|bv|nv|plc|sa|ag|pte|pvt|private|co|company|technologies|technology|labs|holdings|group)\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** Parse an ISO-ish date to a strict ISO string, or undefined. */
export function toIsoDate(value?: string | number | null): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const ms = typeof value === "number" ? value : Date.parse(String(value));
  if (!Number.isFinite(ms) || Number.isNaN(ms)) return undefined;
  const date = new Date(ms);
  // Guard against epoch-adjacent garbage and far-future parse artefacts.
  const year = date.getUTCFullYear();
  if (year < 1990 || year > 2100) return undefined;
  return date.toISOString();
}

/** Collapse whitespace and trim; returns undefined for empty results. */
export function clean(value?: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
