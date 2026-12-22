import { BlockedAddressError, assertFetchableUrl } from "@/server/net/ip-rules";
import { SOURCE_META } from "@/lib/sources/catalog";
import type { HttpClient } from "@/server/ingestion/types";

/**
 * Works out which ATS a company uses and what its board identifier is.
 *
 * Three strategies, in order:
 *   1. Parse the careers URL itself — `boards.greenhouse.io/vercel` tells us
 *      everything with no network call.
 *   2. Recognise the URL as something that is *not* a company careers page
 *      at all: an opportunity listing on a third-party platform, or an ATS
 *      variant this detector cannot address.
 *   3. Fetch the page and look for an embedded board: companies that host
 *      careers on their own domain almost always iframe or fetch their ATS.
 *
 * The detector reports a confidence and the evidence it matched on, so a bad
 * guess can be audited rather than silently creating a wrong board.
 *
 * ## Why step 2 exists
 *
 * `detectAts` used to answer `null` for four completely different
 * situations — an unrecognised URL, a page that could not be fetched, a
 * Workday variant with no addressable coordinates, and a HackerEarth
 * challenge page — and the admin console rendered all four as "No ATS
 * detected". For the last of those the sentence is not merely unhelpful,
 * it is wrong: a challenge page has no ATS behind it to detect, so
 * reporting a failed careers-page lookup describes a failure that did not
 * happen. `detectAtsDetailed` keeps the four apart; `detectAts` is the
 * narrowing adapter for callers that only want a board or nothing.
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

/* -------------------------------------------------------------------------- */
/*  Third-party opportunity platforms                                          */
/* -------------------------------------------------------------------------- */

/**
 * A host that publishes opportunities itself, rather than hosting one
 * company's board.
 *
 * Every entry names a source that already exists in `SOURCE_CATALOG`, so
 * the label and the integration status come from the one registry the
 * admin dashboard already renders — nothing here re-states whether a
 * platform is reachable, and nothing here can drift from it.
 *
 * A URL on one of these hosts is an *opportunity*, not an employer. There
 * is no board token to find, and the page frequently links out to real
 * ATS boards belonging to other companies — which is exactly why this
 * check runs before the HTML pass. Reading a Greenhouse link off a
 * HackerEarth challenge page and filing it as HackerEarth's board would
 * attribute one company's jobs to another.
 */
export interface OpportunityPlatform {
  /** The id of the matching entry in `SOURCE_CATALOG`. */
  sourceId: string;
  /** Tested against the hostname with any leading `www.` removed. */
  host: RegExp;
  /** What a URL on this host is, in the singular. */
  what: string;
}

const OPPORTUNITY_PLATFORMS: OpportunityPlatform[] = [
  { sourceId: "hackerearth", host: /(^|\.)hackerearth\.com$/i, what: "a challenge, hackathon or hiring-challenge listing" },
  { sourceId: "unstop", host: /(^|\.)(unstop\.com|dare2compete\.com)$/i, what: "a competition, job or internship listing" },
  { sourceId: "devfolio", host: /(^|\.)devfolio\.co$/i, what: "a hackathon listing" },
  { sourceId: "devpost", host: /(^|\.)devpost\.com$/i, what: "a hackathon listing" },
  { sourceId: "mlh", host: /(^|\.)mlh\.io$/i, what: "a hackathon listing" },
  { sourceId: "hackclub", host: /(^|\.)hackclub\.com$/i, what: "a hackathon listing" },
  { sourceId: "kaggle", host: /(^|\.)kaggle\.com$/i, what: "a competition listing" },
  { sourceId: "topcoder", host: /(^|\.)topcoder\.com$/i, what: "a challenge listing" },
  { sourceId: "codeforces", host: /(^|\.)codeforces\.com$/i, what: "a contest listing" },
  { sourceId: "hackerrank", host: /(^|\.)hackerrank\.com$/i, what: "a contest or hiring-challenge listing" },
  { sourceId: "internshala", host: /(^|\.)internshala\.com$/i, what: "an internship or job listing" },
  { sourceId: "naukri", host: /(^|\.)naukri\.com$/i, what: "a job listing" },
  { sourceId: "foundit", host: /(^|\.)foundit\.(in|com)$/i, what: "a job listing" },
  { sourceId: "hirist", host: /(^|\.)hirist\.(tech|com)$/i, what: "a job listing" },
  { sourceId: "cutshort", host: /(^|\.)cutshort\.io$/i, what: "a job listing" },
  { sourceId: "instahyre", host: /(^|\.)instahyre\.com$/i, what: "a job listing" },
  { sourceId: "apna", host: /(^|\.)apna\.co$/i, what: "a job listing" },
  { sourceId: "wellfound", host: /(^|\.)(wellfound\.com|angel\.co)$/i, what: "a job listing" },
  { sourceId: "freshersworld", host: /(^|\.)freshersworld\.com$/i, what: "a fresher job or internship listing" },
  { sourceId: "acciojob", host: /(^|\.)acciojob\.com$/i, what: "a job listing" },
  { sourceId: "hiringcafe", host: /(^|\.)hiring\.cafe$/i, what: "an aggregated job listing" },
  { sourceId: "linkedin", host: /(^|\.)linkedin\.com$/i, what: "a job listing" },
  { sourceId: "indeed", host: /(^|\.)indeed\.(com|co\.in)$/i, what: "a job listing" },
  { sourceId: "glassdoor", host: /(^|\.)glassdoor\.(com|co\.in|co\.uk)$/i, what: "a job listing" },
  { sourceId: "remoteok", host: /(^|\.)remoteok\.(com|io)$/i, what: "a remote job listing" },
  { sourceId: "remotive", host: /(^|\.)remotive\.(com|io)$/i, what: "a remote job listing" },
  { sourceId: "jobicy", host: /(^|\.)(jobicy\.com|jobi\.cy)$/i, what: "a remote job listing" },
  { sourceId: "arbeitnow", host: /(^|\.)arbeitnow\.com$/i, what: "a job listing" },
  { sourceId: "buddy4study", host: /(^|\.)buddy4study\.com$/i, what: "a scholarship listing" },
  { sourceId: "nsp", host: /(^|\.)scholarships\.gov\.in$/i, what: "a scholarship scheme" },
  { sourceId: "daad", host: /(^|\.)daad\.de$/i, what: "a scholarship or fellowship listing" },
];

/**
 * Recognise a third-party opportunity page from its URL alone.
 *
 * `reference` is the last path segment, carried verbatim as the thing the
 * operator pasted. It is deliberately *not* parsed into a company name:
 * `blue-vonder-software-development-engineer-hiring-challenge` looks like
 * it begins with a company, and reading one out of it would be a guess
 * printed with the same confidence as a fact.
 */
export function detectOpportunityPlatform(url: string): {
  platform: OpportunityPlatform;
  /** Human-readable platform name, from `SOURCE_CATALOG`. */
  label: string;
  /** The URL's last path segment, verbatim, when it has one. */
  reference?: string;
} | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const platform = OPPORTUNITY_PLATFORMS.find((p) => p.host.test(host));
  if (!platform) return null;

  const segments = parsed.pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1];

  return {
    platform,
    label: SOURCE_META[platform.sourceId]?.label ?? platform.sourceId,
    reference: last && last.length > 1 ? last : undefined,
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
 * What one careers URL turned out to be.
 *
 * Only `detected` carries a board. The other four are reasons, each
 * actionable in a different way, and each previously indistinguishable
 * from the others.
 */
export type DiscoveryOutcome =
  /** An ATS board was identified, and probed when a probe was supplied. */
  | { status: "detected"; detection: DiscoveryResult }
  /** A listing on a third-party platform. There is no company board here. */
  | {
      status: "opportunity_page";
      sourceId: string;
      label: string;
      what: string;
      reference?: string;
    }
  /** Recognisably an ATS, with no coordinates this detector can address. */
  | { status: "unsupported_ats"; ats: string; detail: string }
  /** The page could not be read, so nothing can be concluded about it. */
  | { status: "unreachable"; detail: string }
  /** Read in full, and carrying no reference to any supported ATS. */
  | { status: "no_ats"; detail: string };

/** Run the probe, if one was given, and fold its verdict into the result. */
async function withProbe(
  detection: AtsDetection,
  careersUrl: string,
  probe?: (
    sourceId: string,
    boardIdentifier: string,
  ) => Promise<{ ok: boolean; jobCount?: number }>,
): Promise<DiscoveryResult> {
  const result: DiscoveryResult = { ...detection, careersUrl };
  if (!probe) return result;

  try {
    const probed = await probe(detection.sourceId, detection.boardIdentifier);
    result.verified = probed.ok;
    result.jobCount = probed.jobCount;
    // Confirming the board actually answers is the strongest signal there is.
    result.confidence = probed.ok
      ? Math.max(result.confidence, 0.99)
      : Math.min(result.confidence, 0.3);
  } catch {
    result.verified = false;
  }
  return result;
}

/**
 * Full classification for one URL: the URL itself, then the platform
 * registry, then the page body.
 *
 * `probe` is injected rather than imported so this module stays free of the
 * connector registry and can be unit-tested without network access.
 *
 * This never writes anything. Classification and recording are separate
 * steps precisely so that an outcome other than `detected` cannot reach
 * the registry.
 */
export async function detectAtsDetailed(
  careersUrl: string,
  http: HttpClient,
  probe?: (
    sourceId: string,
    boardIdentifier: string,
  ) => Promise<{ ok: boolean; jobCount?: number }>,
): Promise<DiscoveryOutcome> {
  const fromUrl = detectFromUrl(careersUrl);
  if (fromUrl) {
    return { status: "detected", detection: await withProbe(fromUrl, careersUrl, probe) };
  }

  /*
   * Before the fetch, not after. These pages routinely link to real ATS
   * boards belonging to the companies running a challenge, and the HTML
   * pass would happily read one of those and file it under the platform's
   * own name.
   */
  const platform = detectOpportunityPlatform(careersUrl);
  if (platform) {
    return {
      status: "opportunity_page",
      sourceId: platform.platform.sourceId,
      label: platform.label,
      what: platform.platform.what,
      reference: platform.reference,
    };
  }

  if (WORKDAY_SITE_HOST.test(careersUrl)) {
    return {
      status: "unsupported_ats",
      ats: "workday",
      detail:
        "This is a Workday board on myworkdaysite.com, which carries the tenant in the path rather than the hostname. " +
        "The connector addresses tenants by hostname, so these coordinates cannot be derived from this URL. " +
        "If the same board is published at <tenant>.wd<N>.myworkdayjobs.com, paste that URL instead.",
    };
  }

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

  let html: string;
  try {
    html = await http.getText(careersUrl, {
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
  } catch (error) {
    /*
     * A refused address is reported, not swallowed.
     *
     * A timeout, a 500 or a redirect loop means "nothing can be concluded
     * about this page", which is a different answer from "this page has
     * no ATS" and is now reported as such. A blocked address is different
     * again: it means somebody aimed this at the inside of the network,
     * and answering anything other than that both hides it and tells them
     * nothing about why their URL was refused.
     *
     * Callers that sweep many URLs (Reddit, search results) catch this
     * per URL and carry on; the interactive endpoint turns it into a
     * 400 that says which address was refused.
     */
    if (error instanceof BlockedAddressError) throw error;
    return {
      status: "unreachable",
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const fromHtml = detectFromHtml(html);
  if (fromHtml) {
    return { status: "detected", detection: await withProbe(fromHtml, careersUrl, probe) };
  }

  return {
    status: "no_ats",
    detail:
      `Read ${html.length.toLocaleString()} bytes of HTML and found no link to a supported ATS ` +
      "(Greenhouse, Lever, Ashby, Workable, Recruitee, SmartRecruiters or Workday). " +
      "The page may render its board client-side, or run an ATS this detector does not know.",
  };
}

/**
 * Full detection for one careers URL, reduced to a board or nothing.
 *
 * The adapter for sweeps — Reddit, SerpAPI, the pilot scripts — which have
 * nothing to do with a classification they cannot act on. Anything that
 * needs to tell the four non-detections apart calls
 * `detectAtsDetailed` instead.
 */
export async function detectAts(
  careersUrl: string,
  http: HttpClient,
  probe?: (
    sourceId: string,
    boardIdentifier: string,
  ) => Promise<{ ok: boolean; jobCount?: number }>,
): Promise<DiscoveryResult | null> {
  const outcome = await detectAtsDetailed(careersUrl, http, probe);
  return outcome.status === "detected" ? outcome.detection : null;
}
