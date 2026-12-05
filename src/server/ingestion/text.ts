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
