import {
  extractFeed,
  extractSitemap,
  extractStructured,
  looksClientRendered,
  stripTags,
} from "@/server/crawler/extractors";
import type { HttpClient } from "@/server/ingestion/types";

/**
 * Finding an employer's own careers page, and the machine-readable job
 * data behind it.
 *
 * ## Why this exists
 *
 * The ATS prober resolved 7 of 28 companies in Gate 3. The other 21 were
 * not missing — Zepto, Zerodha, PhonePe and the rest run their hiring on
 * their own websites. That is where the remaining coverage actually is,
 * and no amount of guessing ATS tokens reaches it.
 *
 * ## This module decides *what to fetch*, never *how to read it*
 *
 * Gate 2 already built the extraction engine — `extractJsonLd`,
 * `extractFeed`, `extractSitemap`, `extractHtml`, `extractPdfText`, and
 * the `JS_RENDER_REQUIRED` / `OCR_REQUIRED` statuses that stop an
 * unreadable page from looking like an empty one. None of that is
 * repeated here. This module finds the company's real domain, finds the
 * page where its jobs live, and hands the bytes to those extractors.
 *
 * ## What "found" has to mean
 *
 * A careers page that answers 200 is evidence of nothing. Marketing sites
 * return 200 for almost any path and a soft-404 reads exactly like a real
 * page. So a discovery only counts when both hold:
 *
 *   - the domain is confirmed the company's own, from the page's own
 *     content rather than from the fact that the name fits a URL;
 *   - the page yields job data the publisher chose to emit — `JobPosting`
 *     JSON-LD, a jobs sitemap, or a feed.
 *
 * Anything short of that is reported as what it is, including the very
 * common case of listings drawn by JavaScript. Those are recorded
 * `JS_RENDER_REQUIRED` and left alone: this gate adds no browser.
 */

/** Paths employers actually use, most conventional first. */
export const CAREERS_PATHS = [
  "/careers",
  "/jobs",
  "/career",
  "/careers/jobs",
  "/company/careers",
  "/about/careers",
  "/work-with-us",
  "/join-us",
] as const;

/** Sitemap locations worth trying when robots.txt advertises none. */
export const SITEMAP_GUESSES = [
  "/sitemap.xml",
  "/job-sitemap.xml",
  "/jobs-sitemap.xml",
  "/careers/sitemap.xml",
  "/sitemap_index.xml",
] as const;

export type DomainVerdict =
  | { ok: true; evidence: string }
  | { ok: false; reason: string };

/**
 * The signatures of a domain that is for sale or parked.
 *
 * These pages are assembled from the domain name itself — "meesho
 * Resources and Information" — so they pass a name test with flying
 * colours while belonging to nobody.
 */
const PARKED = new RegExp(
  [
    String.raw`this (?:web\s?site|domain|page) is for sale`,
    String.raw`\b(?:buy|purchase|inquire about) this domain\b`,
    String.raw`\bdomain (?:is )?(?:for sale|may be for sale|parking)\b`,
    String.raw`\bresources and information\b`,
    String.raw`\b(?:hugedomains|sedo|afternic|dan\.com|bodis|parkingcrew|godaddy auctions)\b`,
    String.raw`\bthe (?:owner|domain holder) (?:of this domain )?(?:is|may be) (?:offering|selling)\b`,
  ].join("|"),
  "i",
);

/**
 * Candidate hostnames for a company name.
 *
 * `.com` first because most Indian technology employers use it, then the
 * Indian and startup suffixes. These are candidates only — every one of
 * them is checked against the page's own content before it is believed.
 */
export function candidateDomains(companyName: string): string[] {
  const collapse = (s: string) =>
    s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");

  const full = collapse(companyName);
  if (!full) return [];

  const trimmed = collapse(
    companyName
      .toLowerCase()
      .replace(
        /\b(technologies|technology|labs|software|solutions|systems|services|private|limited|ltd|pvt|inc|corp|co)\b/g,
        " ",
      ),
  );

  /*
   * The trimmed stem first. Companies very rarely put their legal suffix
   * in a domain — it is juspay.com, not juspaytechnologies.com — so
   * trying the trimmed form first usually saves a request, and when the
   * company really does use the longer form the full stem follows.
   */
  const stems = [...new Set([trimmed, full].filter(Boolean))];
  const suffixes = [".com", ".in", ".co.in", ".io", ".ai", ".tech"];
  return stems.flatMap((stem) => suffixes.map((s) => `${stem}${s}`));
}

/**
 * Does this domain actually belong to this company?
 *
 * Judged on the page's own content, because a name that fits a URL is not
 * evidence the URL is theirs — short names collide, and a parked domain
 * answers 200 with a title full of the very words you searched for.
 *
 * The test is deliberately narrow: the company's name must appear where a
 * site states its own identity — the title, the meta description, the
 * og:site_name, or the copyright line. A page that does not say who it is
 * is not confirmed, and an unconfirmed domain is never crawled.
 */
export function verifyDomainOwnership(
  companyName: string,
  html: string,
): DomainVerdict {
  const normalise = (s: string) =>
    s.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();

  const needle = normalise(companyName);
  if (!needle) return { ok: false, reason: "empty company name" };

  /*
   * A domain for sale is not the company's domain.
   *
   * Checked before anything else because a parking page defeats the name
   * test by design — it is built out of the very name you searched for.
   * `meesho.in` served "meesho.in - This website is for sale! - meesho
   * Resources and Information." and was confirmed as Meesho's.
   */
  const parked = PARKED.exec(html);
  if (parked) {
    return {
      ok: false,
      reason: `the page is a domain-parking or for-sale placeholder ("${parked[0].replace(/\s+/g, " ").trim().slice(0, 60)}")`,
    };
  }

  const sites: [string, string][] = [
    ["title", /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html)?.[1] ?? ""],
    [
      "meta description",
      /<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]{0,400}?)["']/i.exec(
        html,
      )?.[1] ?? "",
    ],
    [
      "og:site_name",
      /<meta[^>]+property=["']og:site_name["'][^>]+content=["']([\s\S]{0,200}?)["']/i.exec(
        html,
      )?.[1] ?? "",
    ],
    ["copyright", /(?:©|&copy;|copyright)[\s\S]{0,140}/i.exec(html)?.[0] ?? ""],
  ];

  for (const [where, text] of sites) {
    if (!text) continue;
    if (normalise(stripTags(text)).includes(needle)) {
      return {
        ok: true,
        evidence: `the company name appears in the page ${where}: "${stripTags(text)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 90)}"`,
      };
    }
  }

  return {
    ok: false,
    reason: `the page never identifies itself as "${companyName}" in its title, description, og:site_name or copyright`,
  };
}

export interface RobotsVerdict {
  /** Sitemap URLs robots.txt advertises. */
  sitemaps: string[];
  /** Paths disallowed for a generic agent. */
  disallowed: string[];
  /** True when robots.txt explicitly disallows the careers paths. */
  blocksCareers: boolean;
}

/**
 * Read robots.txt for the two things it can actually tell us.
 *
 * Its `Sitemap:` lines are a published index of the site, which is the
 * shortest route to job pages. Its `Disallow` lines are an instruction we
 * obey.
 *
 * What robots.txt is *not* is permission. A permissive robots.txt is the
 * absence of an objection, and a site with no robots.txt at all has
 * granted nothing — see the header of `crawler/employer-policies.ts`.
 */
export function parseRobots(raw: string): RobotsVerdict {
  const sitemaps: string[] = [];
  const disallowed: string[] = [];

  /* Only the records addressed to everyone apply to us. */
  let applies = false;
  for (const line of raw.split(/\r?\n/)) {
    const text = line.replace(/#.*$/, "").trim();
    if (!text) continue;

    const colon = text.indexOf(":");
    if (colon < 0) continue;
    const key = text.slice(0, colon).trim().toLowerCase();
    const value = text.slice(colon + 1).trim();

    if (key === "sitemap" && value) {
      sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      applies = value === "*";
      continue;
    }
    if (key === "disallow" && applies && value) disallowed.push(value);
  }

  const blocksCareers = disallowed.some(
    (rule) =>
      rule === "/" ||
      (rule.length > 1 && CAREERS_PATHS.some((p) => p.startsWith(rule))),
  );

  return { sitemaps, disallowed, blocksCareers };
}

/** Sitemap URLs whose own name says they index job pages. */
export function jobSitemapsFrom(sitemaps: readonly string[]): string[] {
  return sitemaps.filter((s) => /job|career|opening|position|vacanc/i.test(s));
}

/**
 * Feed links a page declares in its head.
 *
 * Almost every declared feed on a careers page is the company blog —
 * Happiest Minds' careers page declares `/feed/` and `/comments/feed/`,
 * both WordPress defaults and neither a vacancy. Comment feeds are
 * dropped outright and the rest are only a candidate: the caller has to
 * fetch one and find postings before it counts as a jobs feed.
 */
export function declaredFeeds(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(
    /<link[^>]+type=["']application\/(?:rss\+xml|atom\+xml)["'][^>]*>/gi,
  )) {
    const href = /href=["']([^"']+)["']/i.exec(m[0])?.[1];
    if (!href) continue;
    if (/comments?[-_/]?feed|\/comments\b/i.test(href)) continue;
    try {
      out.push(new URL(href, baseUrl).toString());
    } catch {
      /* A malformed href is skipped, never guessed at. */
    }
  }

  /* A feed that names itself for jobs is the one worth trying first. */
  const unique = [...new Set(out)];
  return unique.sort(
    (a, b) => Number(/job|career|vacanc|opening/i.test(b)) - Number(/job|career|vacanc|opening/i.test(a)),
  );
}

/**
 * How an employer publishes its jobs, strongest evidence first.
 *
 * The ordering is not about convenience — it is about how deliberately
 * the employer published. JSON-LD and a jobs sitemap are emitted so that
 * machines will read them. A list of links is our inference about their
 * markup. A client-rendered shell is a page we cannot read at all.
 */
export type JobDataKind =
  /** JobPosting objects embedded in the careers page itself. */
  | "json-ld"
  /** A sitemap of posting URLs, proven by one carrying a JobPosting. */
  | "sitemap"
  /**
   * An RSS or Atom feed of postings, proven by its own entries.
   *
   * Only ever set by `verifyFeed`, after entries shaped like individual
   * postings were found and one of them was shown to carry the
   * employer's own `JobPosting` data.
   */
  | "feed"
  /**
   * A feed the page declares, which has not been shown to carry jobs.
   *
   * Distinct from `feed`, and the distinction is load-bearing. Nearly
   * every declared feed is the company blog — MoEngage's careers page
   * declares WordPress's `/feed/`, which carries marketing posts — so
   * treating a declaration as an invitation approves an employer on the
   * strength of their blog. It is a candidate to follow up, in exactly
   * the sense `links` is, and is graded the same way.
   */
  | "feed-declared"
  /**
   * A listing page whose linked posting pages carry JobPosting data.
   *
   * Distinct from `links`, and the distinction is the whole point. Links
   * alone are our inference about someone's markup. `page-links` means
   * we followed one and found the employer's own structured data on the
   * other end — which is the same invitation as JSON-LD on the index,
   * reached by a different route.
   */
  | "page-links"
  /** Job-shaped links, with nothing structured behind them. */
  | "links"
  | "js-rendered"
  | "none";

/** The kinds that constitute an employer's own invitation to machines. */
export const MACHINE_READABLE: readonly JobDataKind[] = [
  "json-ld",
  "sitemap",
  "feed",
  "page-links",
];

export function isMachineReadable(kind: JobDataKind): boolean {
  return MACHINE_READABLE.includes(kind);
}

export interface CareersFinding {
  url: string;
  kind: JobDataKind;
  /** How many job-ish items that evidence points at. */
  count: number;
  /** URLs worth fetching next — a sitemap, a feed, or job detail pages. */
  followUps: string[];
  detail: string;
}

const JOB_LINK =
  /\/(jobs?|careers?|openings?|positions?|vacanc(?:y|ies)|opportunit(?:y|ies))\/[^/?#]{2,}/i;
const NOT_A_JOB =
  /\/(search|results?|browse|category|tag|page|faq|blog|privacy|terms)(\/|$)/i;

/**
 * Pages that live under /careers/ and are not vacancies.
 *
 * Every careers section has them, and they match the job-URL shape
 * exactly. PhonePe's sitemap is the case that proved it: six URLs under
 * `/careers/`, of which five were "life at", "diversity and inclusion",
 * "learning and growth", "privacy notice" and a listing index — and
 * zero were postings. Counting those as jobs would have registered a
 * board that could only ever produce marketing copy.
 */
/** Whole segments that are never a vacancy. */
const SECTION_EXACT = new Set([
  "life", "culture", "values", "value", "benefits", "perks", "inclusion",
  "belonging", "growth", "team", "teams", "department", "departments",
  "location", "locations", "office", "offices", "student", "students",
  "graduate", "graduates", "intern", "interns", "internship", "internships",
  "opening", "openings", "job", "jobs", "role", "roles", "vacancies",
  "apply", "faq", "faqs", "contact", "event", "events", "stories", "story",
  "blog", "news", "about", "overview", "home", "index", "search", "all",
  "privacy", "terms", "cookies", "notice", "hiring", "process",
]);

/** Segment beginnings that are never a vacancy, whatever follows. */
const SECTION_PREFIX = [
  "life-at", "life_at", "our-culture", "our-values", "our-team",
  "diversity", "inclusion", "belonging", "learning-and", "learning_and",
  "hiring-process", "how-we", "why-", "privacy-", "privacy_", "notice-",
  "terms-", "cookie", "job-opening", "all-jobs", "open-roles", "open-positions",
  "early-careers", "campus", "meet-", "student-", "graduate-programme",
  "benefits-", "perks-", "work-culture", "equal-opportunity",
];

/**
 * A sitemap or page URL that could be one specific vacancy.
 *
 * The exclusions matter more than the inclusions. Every careers section
 * has a handful of pages that match the job-URL shape exactly and are
 * not vacancies, and counting them produces a board that ingests
 * marketing copy under a company's name.
 */
export function looksLikeOnePosting(url: string): boolean {
  if (!JOB_LINK.test(url) || NOT_A_JOB.test(url)) return false;

  const path = url.split(/[?#]/)[0]!.replace(/\/+$/, "");
  const last = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (!last) return false;

  if (SECTION_EXACT.has(last)) return false;
  if (SECTION_PREFIX.some((p) => last.startsWith(p))) return false;
  return true;
}

/**
 * ATS boards an employer's own page links out to.
 *
 * A careers page that is "about working here" plus a button to
 * Greenhouse is extremely common, and from here it reads as a page with
 * no job data — which is true but unhelpful, because the jobs are one
 * link away on a board this project already knows how to read. Surfacing
 * the link turns a dead end into a lead for the existing ATS prober
 * rather than a reason to build anything new.
 */
export function atsLinksIn(html: string): { sourceId: string; boardId: string }[] {
  const patterns: [string, RegExp][] = [
    ["greenhouse", /(?:job-)?boards(?:-api)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9][a-z0-9-]{1,40})/gi],
    ["lever", /jobs\.(?:eu\.)?lever\.co\/([a-z0-9][a-z0-9-]{1,40})/gi],
    ["ashby", /jobs\.ashbyhq\.com\/([a-z0-9][a-z0-9-]{1,40})/gi],
    ["smartrecruiters", /(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9][A-Za-z0-9-]{1,40})/gi],
    ["workable", /(?:apply|[a-z0-9-]+)\.workable\.com\/([a-z0-9][a-z0-9-]{1,40})/gi],
    ["recruitee", /([a-z0-9][a-z0-9-]{1,40})\.recruitee\.com/gi],
  ];

  const out = new Map<string, { sourceId: string; boardId: string }>();
  for (const [sourceId, pattern] of patterns) {
    for (const m of html.matchAll(pattern)) {
      const boardId = m[1]?.toLowerCase();
      if (!boardId || boardId === "www" || boardId === "apply") continue;
      out.set(`${sourceId}/${boardId}`, { sourceId, boardId });
    }
  }
  return [...out.values()];
}

/** Links on a listing page that look like individual postings. */
export function jobLinksIn(html: string, baseUrl: string): string[] {
  let baseHost: string;
  try {
    baseHost = new URL(baseUrl).host;
  } catch {
    return [];
  }

  const out: string[] = [];
  for (const m of html.matchAll(/<a[^>]+href=["']([^"'#]+)["']/gi)) {
    const href = m[1]!;
    if (/^(mailto:|tel:|javascript:)/i.test(href)) continue;
    if (!looksLikeOnePosting(href)) continue;
    try {
      const abs = new URL(href, baseUrl);
      if (abs.protocol !== "https:" && abs.protocol !== "http:") continue;
      // Stay on the employer's own site; a link out to an ATS is a
      // different lead, which the ATS prober already covers.
      if (abs.host !== baseHost) continue;
      out.push(abs.toString());
    } catch {
      /* unparseable href */
    }
  }
  return [...new Set(out)];
}

/**
 * Decide what one fetched careers page offers, using the Gate 2
 * extractors rather than a second set of parsers.
 */
export function inspectCareersPage(url: string, html: string): CareersFinding {
  const structured = extractStructured(html, url);
  if (structured.status === "OK" && structured.opportunities.length > 0) {
    return {
      url,
      kind: "json-ld",
      count: structured.opportunities.length,
      followUps: structured.opportunities
        .map((o) => o.applicationUrl)
        .filter((u): u is string => Boolean(u)),
      detail: `${structured.opportunities.length} JobPosting object(s) in JSON-LD — published for machine consumption`,
    };
  }

  /*
   * Links before feeds, deliberately.
   *
   * A declared feed is nearly always the company blog, while a job-shaped
   * link on a careers page is at least about hiring. Both are candidates
   * that the caller must verify by fetching; this order decides which is
   * tried first, and trying the links first is what makes the common
   * "careers page plus WordPress blog" site resolve correctly.
   */
  const links = jobLinksIn(html, url);
  if (links.length > 0) {
    return {
      url,
      kind: "links",
      count: links.length,
      followUps: links.slice(0, 100),
      detail: `${links.length} link(s) shaped like individual postings — our inference from their markup, not their statement`,
    };
  }

  const feeds = declaredFeeds(html, url);
  if (feeds.length > 0) {
    return {
      url,
      kind: "feed-declared",
      count: feeds.length,
      followUps: feeds,
      detail: `declares ${feeds.length} feed(s), unverified: ${feeds.slice(0, 2).join(", ")}`,
    };
  }

  if (looksClientRendered(html)) {
    return {
      url,
      kind: "js-rendered",
      count: 0,
      followUps: [],
      detail:
        "JS_RENDER_REQUIRED — the listings are drawn client-side; this gate adds no browser, so the page is recorded rather than read",
    };
  }

  return {
    url,
    kind: "none",
    count: 0,
    followUps: [],
    detail: "no job data in the served HTML",
  };
}

export interface CompanyCareersDiscovery {
  companyName: string;
  domain: string | null;
  domainEvidence: string | null;
  careersUrl: string | null;
  finding: CareersFinding | null;
  robots: RobotsVerdict | null;
  /**
   * ATS boards the employer's own pages link out to.
   *
   * Not used here — they belong to the existing ATS prober, which
   * already knows how to read those boards. Reported so that "this site
   * publishes nothing for machines" can be followed by "but its jobs are
   * on Greenhouse under this token".
   */
  atsHints: { sourceId: string; boardId: string }[];
  /** Everything tried, so a miss is auditable rather than mysterious. */
  attempts: { url: string; outcome: string }[];
}

/**
 * The whole discovery for one company: domain, then robots, then the
 * careers page, then the sitemap if the page offered nothing structured.
 *
 * `http` is expected to be a client the caller has already gated. This
 * function decides what is worth fetching; it never decides what is
 * permitted to be fetched.
 */
export async function discoverCompanyCareers(
  companyName: string,
  http: HttpClient,
  options: { domains?: readonly string[]; maxDomains?: number } = {},
): Promise<CompanyCareersDiscovery> {
  const attempts: { url: string; outcome: string }[] = [];
  const candidates = options.domains ?? candidateDomains(companyName);
  const maxDomains = options.maxDomains ?? 4;
  const atsHints = new Map<string, { sourceId: string; boardId: string }>();

  const result = (
    domain: string | null,
    domainEvidence: string | null,
    robots: RobotsVerdict | null,
    careersUrl: string | null = null,
    finding: CareersFinding | null = null,
  ): CompanyCareersDiscovery => ({
    companyName,
    domain,
    domainEvidence,
    careersUrl,
    finding,
    robots,
    atsHints: [...atsHints.values()],
    attempts,
  });

  /* 1. Whose domain is this? */
  let domain: string | null = null;
  let domainEvidence: string | null = null;

  for (const candidate of candidates.slice(0, maxDomains)) {
    const root = `https://${candidate}/`;
    let html: string;
    try {
      html = await http.getText(root);
    } catch (error) {
      attempts.push({ url: root, outcome: `unreachable — ${short(error)}` });
      continue;
    }
    const verdict = verifyDomainOwnership(companyName, html);
    if (verdict.ok) {
      domain = candidate;
      domainEvidence = verdict.evidence;
      attempts.push({ url: root, outcome: `confirmed — ${verdict.evidence}` });
      break;
    }
    attempts.push({ url: root, outcome: `not confirmed — ${verdict.reason}` });
  }

  if (!domain) return result(null, null, null);

  /* 2. What does robots.txt say? */
  let robots: RobotsVerdict | null = null;
  const robotsUrl = `https://${domain}/robots.txt`;
  try {
    robots = parseRobots(await http.getText(robotsUrl));
    attempts.push({
      url: robotsUrl,
      outcome: `${robots.sitemaps.length} sitemap(s), ${robots.disallowed.length} disallow rule(s)${
        robots.blocksCareers ? " — DISALLOWS THE CAREERS PATHS" : ""
      }`,
    });
  } catch {
    attempts.push({ url: robotsUrl, outcome: "no robots.txt served" });
  }

  if (robots?.blocksCareers) {
    // An explicit instruction, and the end of the matter.
    return result(domain, domainEvidence, robots);
  }

  /*
   * 3. The careers page itself.
   *
   * Both shapes, because employers use both: a path on the main site,
   * and a dedicated careers host. The subdomains come second — a company
   * that has both usually links the two, and the path is the cheaper
   * guess.
   */
  let best: CareersFinding | null = null;

  const careersUrls = [
    ...CAREERS_PATHS.map((p) => `https://${domain}${p}`),
    `https://careers.${domain}/`,
    `https://jobs.${domain}/`,
  ];

  for (const url of careersUrls) {
    let html: string;
    try {
      html = await http.getText(url);
    } catch (error) {
      attempts.push({ url, outcome: `not served — ${short(error)}` });
      continue;
    }

    for (const hint of atsLinksIn(html)) {
      atsHints.set(`${hint.sourceId}/${hint.boardId}`, hint);
    }

    const finding = inspectCareersPage(url, html);
    attempts.push({ url, outcome: `${finding.kind} — ${finding.detail}` });

    if (finding.kind === "json-ld") {
      return result(domain, domainEvidence, robots, url, finding);
    }

    /*
     * A list of links is an inference. Following one turns it into an
     * observation: if the posting page carries the employer's own
     * JobPosting data, they are publishing for machines after all, and
     * only the route to it differed.
     */
    if (finding.kind === "links" && finding.followUps.length > 0) {
      const sample = finding.followUps[0]!;
      try {
        const sampleLd = extractStructured(await http.getText(sample), sample);
        if (sampleLd.status === "OK" && sampleLd.opportunities.length > 0) {
          const upgraded: CareersFinding = {
            ...finding,
            kind: "page-links",
            detail: `${finding.count} posting link(s); verified on ${sample}: "${sampleLd.opportunities[0]!.title}" published as JobPosting JSON-LD`,
          };
          attempts.push({ url: sample, outcome: `page-links — ${upgraded.detail}` });
          return result(domain, domainEvidence, robots, url, upgraded);
        }
        attempts.push({
          url: sample,
          outcome: `a linked posting carries no JobPosting data (${sampleLd.status}), so the links stay an inference`,
        });
      } catch (error) {
        attempts.push({ url: sample, outcome: `sample not served — ${short(error)}` });
      }
    }

    /*
     * A declared feed is a candidate, never a conclusion. Nearly every
     * one is the company blog — Happiest Minds' careers page declares
     * WordPress's `/feed/`, which carries press releases — so it counts
     * only once its own entries are shown to be vacancies.
     */
    if (finding.kind === "feed-declared") {
      const verified = await verifyFeed(finding.followUps, http, attempts);
      if (verified) {
        return result(domain, domainEvidence, robots, verified.url, verified);
      }
      /*
       * Verification failed, so the finding stays `feed-declared` and
       * falls through to `best` as the weak candidate it is. It is kept
       * rather than dropped because "this page declares only a blog
       * feed" is a more useful thing for a reviewer to read than
       * "nothing found", and it is no longer machine-readable, so it
       * cannot approve the employer on the way past.
       */
    }

    if (!best || rank(finding.kind) > rank(best.kind)) best = finding;
  }

  /* 4. A jobs sitemap, when the page itself published nothing structured. */
  const sitemapQueue = [
    ...jobSitemapsFrom(robots?.sitemaps ?? []),
    ...(robots?.sitemaps ?? []),
    ...SITEMAP_GUESSES.map((p) => `https://${domain}${p}`),
  ];

  const seen = new Set<string>();
  for (let i = 0; i < sitemapQueue.length && seen.size < 8; i++) {
    const sitemapUrl = sitemapQueue[i]!;
    if (seen.has(sitemapUrl)) continue;
    seen.add(sitemapUrl);

    let xml: string;
    try {
      xml = await http.getText(sitemapUrl);
    } catch (error) {
      attempts.push({ url: sitemapUrl, outcome: `not served — ${short(error)}` });
      continue;
    }

    const parsed = extractSitemap(xml, sitemapUrl);
    if (parsed.status !== "OK") {
      attempts.push({
        url: sitemapUrl,
        outcome: `unusable — ${parsed.notes[0] ?? parsed.status}`,
      });
      continue;
    }

    if (parsed.isIndex) {
      // Follow only the children named for jobs; a full site index is
      // thousands of marketing URLs and none of them are postings.
      const children = jobSitemapsFrom(parsed.sitemaps.map((s) => s.loc));
      attempts.push({
        url: sitemapUrl,
        outcome: `index of ${parsed.sitemaps.length} sitemap(s); ${children.length} named for jobs`,
      });
      sitemapQueue.push(...children);
      continue;
    }

    const jobEntries = parsed.entries.filter((e) => looksLikeOnePosting(e.loc));
    if (jobEntries.length === 0) {
      attempts.push({
        url: sitemapUrl,
        outcome: `${parsed.entries.length} URL(s), none shaped like an individual posting`,
      });
      continue;
    }

    /*
     * A URL shaped like a job is not a job. The approval standard is that
     * the employer publishes job data for machines, so the sitemap has to
     * prove it: one of its URLs is fetched and must carry a JobPosting.
     *
     * This is the check PhonePe's sitemap failed — six URLs under
     * /careers/, none of them a vacancy — and without it the pilot would
     * have registered a board that could only ever produce marketing
     * pages.
     */
    const sample = jobEntries[0]!.loc;
    let proven = false;
    let sampleNote = "";
    try {
      const sampleHtml = await http.getText(sample);
      const sampleLd = extractStructured(sampleHtml, sample);
      proven = sampleLd.status === "OK" && sampleLd.opportunities.length > 0;
      sampleNote = proven
        ? `verified on ${sample}: ${sampleLd.opportunities[0]!.title}`
        : `${sample} carries no JobPosting data (${sampleLd.status})`;
    } catch (error) {
      sampleNote = `${sample} could not be read — ${short(error)}`;
    }

    if (!proven) {
      attempts.push({
        url: sitemapUrl,
        outcome: `${jobEntries.length} job-shaped URL(s) but not a jobs index — ${sampleNote}`,
      });
      continue;
    }

    const finding: CareersFinding = {
      url: sitemapUrl,
      kind: "sitemap",
      count: jobEntries.length,
      followUps: jobEntries.map((e) => e.loc),
      detail: `sitemap listing ${jobEntries.length} posting URL(s), ${sampleNote}`,
    };
    attempts.push({ url: sitemapUrl, outcome: `sitemap — ${finding.detail}` });
    return result(domain, domainEvidence, robots, sitemapUrl, finding);
  }

  /*
   * Nothing machine-readable. `best` still carries the most informative
   * thing seen — usually `js-rendered`, which is a real finding about
   * why we cannot read the page, not an absence of jobs.
   */
  return result(domain, domainEvidence, robots, best?.url ?? null, best);
}

/**
 * Is any of these feeds actually a feed of vacancies?
 *
 * The test is the entries themselves: a jobs feed links to postings. One
 * of those links is fetched and must carry the employer's own
 * `JobPosting` data, which is the same standard the sitemap route and
 * the page-links route are held to.
 */
async function verifyFeed(
  feeds: readonly string[],
  http: HttpClient,
  attempts: { url: string; outcome: string }[],
): Promise<CareersFinding | null> {
  for (const feedUrl of feeds.slice(0, 2)) {
    let xml: string;
    try {
      xml = await http.getText(feedUrl);
    } catch (error) {
      attempts.push({ url: feedUrl, outcome: `feed not served — ${short(error)}` });
      continue;
    }

    const parsed = extractFeed(xml, feedUrl);
    if (parsed.status !== "OK") {
      attempts.push({ url: feedUrl, outcome: `not a usable feed (${parsed.status})` });
      continue;
    }

    const postingLinks = parsed.links.filter((l) => looksLikeOnePosting(l));
    if (postingLinks.length === 0) {
      attempts.push({
        url: feedUrl,
        outcome: `${parsed.opportunities.length} entr(ies), none linking to a posting — a blog or news feed, not a jobs feed`,
      });
      continue;
    }

    const sample = postingLinks[0]!;
    try {
      const sampleLd = extractStructured(await http.getText(sample), sample);
      if (sampleLd.status === "OK" && sampleLd.opportunities.length > 0) {
        return {
          url: feedUrl,
          kind: "feed",
          count: postingLinks.length,
          followUps: postingLinks,
          detail: `feed of ${postingLinks.length} posting(s), verified on ${sample}: "${sampleLd.opportunities[0]!.title}"`,
        };
      }
      attempts.push({
        url: sample,
        outcome: `a feed entry carries no JobPosting data (${sampleLd.status})`,
      });
    } catch (error) {
      attempts.push({ url: sample, outcome: `feed entry not served — ${short(error)}` });
    }
  }
  return null;
}

/**
 * How informative one finding is, when several pages were inspected.
 *
 * A total order, so the choice of `best` never depends on which page
 * happened to be checked first. Job-shaped links outrank an unverified
 * declared feed for the reason given at `inspectCareersPage`: a link on a
 * careers page is at least about hiring, while a declared feed is usually
 * the blog.
 */
function rank(kind: JobDataKind): number {
  switch (kind) {
    case "json-ld":
      return 7;
    case "sitemap":
      return 6;
    case "page-links":
      return 5;
    case "feed":
      return 4;
    case "links":
      return 3;
    case "feed-declared":
      return 2;
    case "js-rendered":
      return 1;
    default:
      return 0;
  }
}

function short(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").slice(0, 80);
}
