/**
 * Which writing system a listing was posted in.
 *
 * The catalog is India-first but not India-only, and employers publish in
 * their own language: the live catalog currently holds listings whose titles
 * are written in Han characters, sitting in the same feed as English ones.
 * Two bad answers were available and both are refused here:
 *
 *  1. **Translate it.** We have no translation, so any English title we
 *     showed would be invented — and an invented job title is worse than a
 *     foreign one, because it looks authoritative. The rule across this
 *     codebase is that the employer's own words are never replaced.
 *  2. **Hide it.** Dropping every non-English listing would silently delete
 *     genuine opportunities, including ones an Indian applicant could take.
 *
 * So the title is shown exactly as published, and the reader is told what
 * they are looking at. The label names the **script**, which is a fact
 * decidable from the characters themselves — not the language, which is not.
 * Han characters alone cannot distinguish Chinese from Japanese, and
 * Cyrillic cannot distinguish Russian from Ukrainian, so this never claims
 * to. `scriptLabel` returns the script, and the caller words it as such.
 *
 * Pure and dependency-free so both the server and the browser can use it.
 */

/**
 * Scripts worth naming, most-specific first.
 *
 * Order matters for the CJK group: kana and Hangul are decisive, so they are
 * tested before the Han block that Japanese also draws on.
 */
const SCRIPTS: { label: string; pattern: RegExp }[] = [
  // Kana only appears in Japanese, so its presence settles the question.
  { label: "Japanese", pattern: /[぀-ゟ゠-ヿ]/u },
  { label: "Korean", pattern: /[가-힯ᄀ-ᇿ]/u },
  // Han with no kana. Overwhelmingly Chinese, but a kanji-only Japanese
  // title is possible — hence "Han", the script, rather than "Chinese".
  { label: "Han", pattern: /[一-鿿㐀-䶿]/u },
  { label: "Cyrillic", pattern: /[Ѐ-ӿ]/u },
  { label: "Arabic", pattern: /[؀-ۿݐ-ݿ]/u },
  { label: "Hebrew", pattern: /[֐-׿]/u },
  { label: "Devanagari", pattern: /[ऀ-ॿ]/u },
  { label: "Bengali", pattern: /[ঀ-৿]/u },
  { label: "Tamil", pattern: /[஀-௿]/u },
  { label: "Telugu", pattern: /[ఀ-౿]/u },
  { label: "Thai", pattern: /[฀-๿]/u },
  { label: "Greek", pattern: /[Ͱ-Ͽ]/u },
];

/**
 * The non-Latin script a string is written in, or `null` for Latin text.
 *
 * Latin-script languages — French, German, Spanish, Vietnamese — return
 * `null`. They are readable enough beside English that a badge would be
 * noise, and the accents alone do not tell us the language either.
 */
export function detectScript(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const { label, pattern } of SCRIPTS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

/**
 * A short badge for a title in another script, or `null` if none is needed.
 *
 * Deliberately phrased as an observation about the characters. "Written in
 * Han script" is true; "Chinese job" would be a guess, and "Flagship Store
 * Manager" would be a fabrication.
 */
export function scriptLabel(text: string | null | undefined): string | null {
  const script = detectScript(text);
  return script ? `${script} script` : null;
}
