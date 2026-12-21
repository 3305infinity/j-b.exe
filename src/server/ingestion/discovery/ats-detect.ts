import { BlockedAddressError, assertFetchableUrl } from "@/server/net/ip-rules";
import type { HttpClient } from "@/server/ingestion/types";

/**
 * Works out which ATS a company uses and what its board identifier is.
 *
 * Two strategies, in order:
 *   1. Parse the careers URL itself — `boards.greenhouse.io/vercel` tells us
 *      everything with no network call.
 *   2. Fetch the page and look for an embedded board: companies that host
 *      careers on their own domain almost always iframe or fetch their ATS.
 *
 * The detector reports a confidence and the evidence it matched on, so a bad
 * guess can be audited rather than silently creating a wrong board.
 */

export interface AtsDetection {
  sourceId: string;
  boardIdentifier: string;
  confidence: number;
  evidence: string;
}

/**
 * URL shapes for each ATS. Ordered most-specific first so that, say, a
 * Greenhouse `job-boards.greenhouse.io` URL is not caught by a looser rule.
 */
const URL_PATTERNS: {
  sourceId: string;
  pattern: RegExp;
  /** Which capture group holds the board identifier. */
  group: number;
}[] = [
  // Greenhouse's embed script carries the board in a `for=` query parameter,
  // e.g. /embed/job_board/js?for=acmecorp — check that before the path rules,
  // which would otherwise capture "embed" or "job_board".
  { sourceId: "greenhouse", pattern: /greenhouse\.io\/[^\s"']*[?&]for=([a-z0-9_-]+)/i, group: 1 },
  { sourceId: "greenhouse", pattern: /(?:job-)?boards(?:-api)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9_-]+)/i, group: 1 },
  { sourceId: "greenhouse", pattern: /greenhouse\.io\/(?:embed\/)?([a-z0-9_-]+)/i, group: 1 },
  { sourceId: "lever", pattern: /jobs\.(?:eu\.)?lever\.co\/([a-z0-9_-]+)/i, group: 1 },
  { sourceId: "lever", pattern: /api\.lever\.co\/v\d\/postings\/([a-z0-9_-]+)/i, group: 1 },
  { sourceId: "ashby", pattern: /jobs\.ashbyhq\.com\/([a-z0-9_.-]+)/i, group: 1 },
  { sourceId: "ashby", pattern: /api\.ashbyhq\.com\/posting-api\/job-board\/([a-z0-9_.-]+)/i, group: 1 },
  { sourceId: "workable", pattern: /apply\.workable\.com\/(?:api\/v\d\/widget\/accounts\/)?([a-z0-9_-]+)/i, group: 1 },
  { sourceId: "workable", pattern: /([a-z0-9_-]+)\.workable\.com/i, group: 1 },
  { sourceId: "recruitee", pattern: /([a-z0-9_-]+)\.recruitee\.com/i, group: 1 },
  { sourceId: "smartrecruiters", pattern: /jobs\.smartrecruiters\.com\/([a-zA-Z0-9_-]+)/i, group: 1 },
  { sourceId: "smartrecruiters", pattern: /api\.smartrecruiters\.com\/v\d\/companies\/([a-zA-Z0-9_-]+)/i, group: 1 },
  { sourceId: "smartrecruiters", pattern: /careers\.smartrecruiters\.com\/([a-zA-Z0-9_-]+)/i, group: 1 },
];

/**
 * Workday, whose board is three values rather than one.
 *
 * Handled apart from `URL_PATTERNS` because those capture a single group
 * and a Workday board needs tenant, instance and site. All three are
 * taken from the URL itself; none is guessed from a company name, which
 * would be a guess with a 404 at the end of it.
 *
 * The locale segment is optional and skipped when present: Workday
 * publishes both `/Cisco_Careers` and `/en-US/Cisco_Careers`, and the
 * site is whichever segment is not a locale.
 *
 * The site's capitalisation is preserved. `External_Career_Site` and
 * `external_experienced` are both real, and lower-casing either on the
 * way through would be inventing a different board.
 */
const WORKDAY_HOST = /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]*)\.(wd\d{1,3})\.myworkdayjobs\.com(\/[^\s"'<>]*)?/i;
/** `en-US`, `en`, `fr-CA` — a locale, not a site. */
const LOCALE = /^[a-z]{2}(?:-[A-Za-z]{2})?$/;

/**
 * Workday's other host, which this deliberately does not parse.
 *
 * `myworkdaysite.com` puts the tenant in the path after `/recruiting/`
 * rather than in the hostname — `wd3.myworkdaysite.com/recruiting/acme/AcmeCareers`
 * — so the host-based rule above cannot produce coordinates for it, and
 * a rule that tried would read the pod as the tenant. Confirmed live on
 * 2026-12-21: the host answers (406 at the root, 422 on a cxs path), so
 * it is a real Workday variant rather than a dead domain.
 *
 * It is matched here only so the detector can say "this is Workday and I
 * cannot address it" instead of silently finding nothing.
 */
const WORKDAY_SITE_HOST = /myworkdaysite\.com/i;

export function detectWorkday(url: string): AtsDetection | null {
  const match = WORKDAY_HOST.exec(url);
  if (!match) return null;

  const [, tenant, instance, path] = match;
  if (!tenant || !instance) return null;

  const segments = (path ?? "")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);

  // The site is the first segment that is not a locale. `/job/...` and
  // anything after it belongs to a posting, not to the board.
  const site = segments.find((s) => !LOCALE.test(s) && s.toLowerCase() !== "job");
  if (!site) return null;

  return {
    sourceId: "workday",
    boardIdentifier: `${tenant.toLowerCase()}:${instance.toLowerCase()}:${site}`,
    confidence: 0.95,
    evidence: `URL matched Workday: tenant "${tenant}", instance "${instance}", site "${site}"`,
  };
}

/** Identifiers that are a path segment of the host, not a board name. */
const RESERVED = new Set([
  "www",
  "api",
  "jobs",
  "job",
  "careers",
  "embed",
  "boards",
  "apply",
  "search",
  "en",
  "us",
  "job_board",
  "embed",
  "js",
]);

/** Detect from a URL alone. Cheap, no network. */
export function detectFromUrl(url: string): AtsDetection | null {
  /*
   * Workday first. Its host would not be caught by any rule below, but
   * ordering it ahead of them also keeps a tenant named "jobs" or
   * "careers" from being swallowed by a looser pattern later.
   */
  const workday = detectWorkday(url);
  if (workday) return workday;

  /*
   * Recognised, and deliberately not addressable. Returning null here
   * rather than falling through stops a `myworkdaysite.com` URL being
   * matched by a later, looser rule and filed under the wrong ATS.
   */
  if (WORKDAY_SITE_HOST.test(url)) return null;

  for (const { sourceId, pattern, group } of URL_PATTERNS) {
    const match = pattern.exec(url);
    const identifier = match?.[group];
    if (!identifier) continue;
    if (RESERVED.has(identifier.toLowerCase())) continue;

    return {
      sourceId,
      boardIdentifier: identifier,
      confidence: 0.95,
      evidence: `URL matched ${sourceId} pattern: ${match[0]}`,
    };
  }
  return null;
}

/**
 * Detect from page HTML. Companies hosting careers on their own domain embed
 * the ATS, so the board identifier is usually in a script src or iframe.
 */
export function detectFromHtml(html: string): AtsDetection | null {
  // Reuse the URL patterns against every URL-looking string in the page.
  const urls = html.match(/https?:\/\/[^\s"'<>)]+/g) ?? [];

  const hits = new Map<string, { detection: AtsDetection; count: number }>();

  for (const url of urls) {
    const detection = detectFromUrl(url);
    if (!detection) continue;
    const key = `${detection.sourceId}:${detection.boardIdentifier}`;
    const existing = hits.get(key);
    if (existing) existing.count++;
    else hits.set(key, { detection, count: 1 });
  }

  if (hits.size === 0) return null;

  // The identifier referenced most often is the real board; one-off links to
  // a single job posting are noise.
  const best = [...hits.values()].sort((a, b) => b.count - a.count)[0];

  return {
    ...best.detection,
    // Page-derived evidence is weaker than a careers URL that *is* the board.
    confidence: best.count > 1 ? 0.85 : 0.6,
    evidence: `Found ${best.count} reference(s) to ${best.detection.sourceId} board "${best.detection.boardIdentifier}" in page HTML`,
  };
}

export interface DiscoveryResult extends AtsDetection {
  careersUrl: string;
  /** Set when the board was probed and confirmed to exist. */
  verified?: boolean;
  jobCount?: number;
}

/**
 * Full detection for one careers URL: try the URL, then the page body.
 *
 * `probe` is injected rather than imported so this module stays free of the
 * connector registry and can be unit-tested without network access.
 */
export async function detectAts(
  careersUrl: string,
  http: HttpClient,
  probe?: (
    sourceId: string,
    boardIdentifier: string,
  ) => Promise<{ ok: boolean; jobCount?: number }>,
): Promise<DiscoveryResult | null> {
  let detection = detectFromUrl(careersUrl);

  if (!detection) {
    /*
     * Second gate, in case a caller passes an unguarded client.
     *
     * The real protection is that `http` here is an SSRF-safe client — the
     * address check has to happen at connect time to survive DNS
     * rebinding, which no check in this function could do. But refusing an
     * obviously bad URL before any client touches it costs nothing, and
     * this function is called with URLs pulled out of Reddit posts and
     * search results, where a `file://` or a loopback address is not a
     * hypothetical.
     */
    assertFetchableUrl(careersUrl);

    try {
      const html = await http.getText(careersUrl, {
        headers: { Accept: "text/html,application/xhtml+xml" },
      });
      detection = detectFromHtml(html);
    } catch (error) {
      /*
       * A refused address is reported, not swallowed.
       *
       * Everything else here — a timeout, a 500, a page that is all
       * JavaScript — means "not discoverable this way", and `null` is the
       * right answer. A blocked address does not: it means somebody aimed
       * this at the inside of the network, and answering "no ATS
       * detected" both hides that and tells them nothing about why their
       * URL was refused.
       *
       * Callers that sweep many URLs (Reddit, search results) catch this
       * per URL and carry on; the interactive endpoint turns it into a
       * 400 that says which address was refused.
       */
      if (error instanceof BlockedAddressError) throw error;

      // A careers page we cannot fetch is simply not discoverable this way.
      return null;
    }
  }

  if (!detection) return null;

  const result: DiscoveryResult = { ...detection, careersUrl };

  if (probe) {
    try {
      const probed = await probe(
        detection.sourceId,
        detection.boardIdentifier,
      );
      result.verified = probed.ok;
      result.jobCount = probed.jobCount;
      // Confirming the board actually answers is the strongest signal there is.
      result.confidence = probed.ok
        ? Math.max(result.confidence, 0.99)
        : Math.min(result.confidence, 0.3);
    } catch {
      result.verified = false;
    }
  }

  return result;
}
