/**
 * Human-readable engagement counts: 42, 850, 1.2K, 13K, 1.4M.
 *
 * Lives in `lib` rather than beside the server-side engagement code because
 * cards render these in the browser, and `server/engagement/counts.ts` is
 * `server-only` — importing it from a client component is a build error.
 *
 * Two rules, both about not overstating:
 *
 *   - Rounding is always **down**. 1,999 is "1.9K", never "2K", so the
 *     displayed number is never larger than the real one.
 *   - Zero is "0". A listing nobody has opened shows a zero rather than
 *     being hidden or given a floor, because an absent number reads as
 *     "unknown" and invites the reader to assume it is higher.
 */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return String(Math.floor(n));
  if (n < 10_000) {
    const k = Math.floor(n / 100) / 10;
    return `${k.toFixed(1)}K`;
  }
  if (n < 1_000_000) return `${Math.floor(n / 1000)}K`;
  const m = Math.floor(n / 100_000) / 10;
  return `${m.toFixed(1)}M`;
}
