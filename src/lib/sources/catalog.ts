/**
 * Source metadata — client-safe.
 *
 * Connector *implementations* live in `src/server/ingestion/connectors/` and
 * pull their metadata from here, so the UI can render source filters and the
 * admin dashboard without importing any server-only code.
 */

export type ConnectorKind =
  | "PUBLIC_API"
  | "AUTHENTICATED_API"
  | "PARTNER_FEED"
  | "SYNDICATION_FEED"
  | "PLACEHOLDER";

export interface SourceMeta {
  id: string;
  label: string;
  kind: ConnectorKind;
  /**
   * The type to assume when a posting's title and employment-type field say
   * nothing more specific.
   *
   * This is contextual, not a guess: an applicant-tracking system is by
   * definition a board of employment positions, so an unqualified posting on
   * one is a full-time role. Sources that mix jobs with hackathons and
   * scholarships deliberately leave this unset, so an unclassifiable posting
   * there is rejected rather than mislabelled.
   */
  defaultOpportunityType?:
    | "INTERNSHIP"
    | "FULL_TIME"
    | "PART_TIME"
    | "HACKATHON"
    | "BUILDATHON"
    | "COMPETITION"
    | "SCHOLARSHIP"
    | "FELLOWSHIP"
    | "RESEARCH"
    | "PROGRAM";
  /** Which group this belongs to in the admin dashboard. */
  group: "ats" | "platform" | "discovery" | "restricted";
  /** Enabled by default when the registry is first seeded. */
  enabledByDefault: boolean;
  defaultSyncIntervalMinutes: number;
  /** Minimum gap between HTTP calls for this source. */
  minRequestIntervalMs: number;
  /**
   * What is needed to make this source work. Null for sources that already
   * do. Rendered verbatim in the admin dashboard.
   */
  accessRequirement: string | null;
  /** Terms-of-service / robots posture. Always stated, never assumed. */
  complianceNote: string;
  docsUrl?: string;
}

/* -------------------------------------------------------------------------- */
/*  1. Public ATS APIs — documented, unauthenticated, intended for syndication */
/* -------------------------------------------------------------------------- */

const ATS: SourceMeta[] = [
  {
    id: "greenhouse",
    defaultOpportunityType: "FULL_TIME",
    label: "Greenhouse",
    kind: "PUBLIC_API",
    group: "ats",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1000,
    accessRequirement: null,
    complianceNote:
      "Greenhouse publishes a documented public Job Board API for exactly this purpose. No credentials, no scraping.",
    docsUrl:
      "https://developers.greenhouse.io/job-board.html",
  },
  {
    id: "lever",
    defaultOpportunityType: "FULL_TIME",
    label: "Lever",
    kind: "PUBLIC_API",
    group: "ats",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1000,
    accessRequirement: null,
    complianceNote:
      "Lever's postings API is public and documented for job-board syndication.",
    docsUrl: "https://github.com/lever/postings-api",
  },
  {
    id: "ashby",
    defaultOpportunityType: "FULL_TIME",
    label: "Ashby",
    kind: "PUBLIC_API",
    group: "ats",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1500,
    accessRequirement: null,
    complianceNote:
      "Ashby's posting API is public per board. Compensation is only returned when the employer opts in.",
    docsUrl: "https://developers.ashbyhq.com/reference/postingapioverview",
  },
  {
    id: "workable",
    defaultOpportunityType: "FULL_TIME",
    label: "Workable",
    kind: "PUBLIC_API",
    group: "ats",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1500,
    accessRequirement: null,
    complianceNote:
      "Workable exposes a public account widget endpoint used by embedded job boards.",
  },
  {
    id: "recruitee",
    defaultOpportunityType: "FULL_TIME",
    label: "Recruitee",
    kind: "PUBLIC_API",
    group: "ats",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1000,
    accessRequirement: null,
    complianceNote:
      "Recruitee publishes a public offers endpoint per career-site subdomain.",
  },
  {
    id: "smartrecruiters",
    defaultOpportunityType: "FULL_TIME",
    label: "SmartRecruiters",
    kind: "PUBLIC_API",
    group: "ats",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1200,
    accessRequirement: null,
    complianceNote:
      "SmartRecruiters' Posting API is public and documented for job distribution.",
    docsUrl: "https://developers.smartrecruiters.com/reference/postings",
  },
];

/* -------------------------------------------------------------------------- */
/*  2. Opportunity platforms — none offer a public listings API today          */
/* -------------------------------------------------------------------------- */

const PLATFORMS: SourceMeta[] = [
  {
    id: "unstop",
    label: "Unstop",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "No public listings API. Needs a partner/API agreement with Unstop. Their site is behind bot protection and their terms prohibit automated collection, so there is no compliant scraping path.",
    complianceNote:
      "Not implemented. Contact Unstop for an official data partnership before enabling.",
  },
  {
    id: "hiringcafe",
    label: "HiringCafe",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "No documented public API. HiringCafe aggregates company career pages — the same companies are reachable directly through their ATS, which is the better path.",
    complianceNote:
      "Not implemented. Prefer discovering the underlying ATS boards instead of re-aggregating an aggregator.",
  },
  {
    id: "kaggle",
    label: "Kaggle",
    kind: "AUTHENTICATED_API",
    group: "platform",
    defaultOpportunityType: "COMPETITION",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "Implemented 2026-12-15, and runs only on the operator's own free API token: set KAGGLE_USERNAME and KAGGLE_KEY from kaggle.json in your Kaggle account settings. GET /api/v1/competitions/list answers 401 without them, so the source reports `configuration-required` until both are present. Never ship or share a token.",
    complianceNote:
      "Official documented API, used with the deployment's own credentials. Their API terms permit non-commercial programmatic access with a token; nothing here bypasses the authentication.",
    docsUrl: "https://www.kaggle.com/docs/api",
  },
  {
    id: "daad",
    label: "DAAD scholarship database",
    kind: "PLACEHOLDER",
    group: "platform",
    defaultOpportunityType: "SCHOLARSHIP",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 1440,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "Checked 2026-12-12: robots.txt permits the canonical scholarship-database path but disallows that database's own print, PDF and stage variants (00462.*), and the application endpoints that carry the data sit under /app-* and /app/bsa/api/, which are disallowed. Crawl-delay is 2s. The permitted surface is the human-facing page; the machine-readable one is not. Would need DAAD's agreement, or a different route to the same scheme data.",
    complianceNote:
      "Not implemented. The landing page is crawlable; the endpoints behind it are not.",
    docsUrl:
      "https://www.daad.de/en/study-and-research-in-germany/scholarships/scholarship-database/",
  },
  {
    id: "buddy4study",
    label: "Buddy4Study",
    kind: "PLACEHOLDER",
    group: "platform",
    defaultOpportunityType: "SCHOLARSHIP",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "Checked 2026-12-12: robots.txt is permissive (it disallows only /media-url/ and /UID/) and publishes a sitemap, so the crawl posture would allow this. The terms page at /terms-and-conditions renders entirely client-side and returns 57 characters of text to an honest client, so the terms governing automated collection cannot be read. Same posture as Unstop: not integrated until the terms can be read and checked.",
    complianceNote:
      "Not implemented. Permissive robots.txt is not consent when the terms are unreadable.",
    docsUrl: "https://www.buddy4study.com/",
  },
  {
    id: "hackerearth",
    label: "HackerEarth",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "HackerEarth's public API covers assessments and compilations, not a challenge/job listing feed. Needs a partner agreement for event data.",
    complianceNote: "Not implemented.",
  },
  {
    id: "hackerrank",
    label: "HackerRank",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "HackerRank's APIs are for Work/Screen customers and are authenticated per-account. No public contest or job feed.",
    complianceNote: "Not implemented.",
  },
  {
    id: "acciojob",
    label: "AccioJob",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "No public API. Listings sit behind an authenticated student portal; automated access would require their permission.",
    complianceNote: "Not implemented.",
  },
  {
    id: "hnhiring",
    label: "Hacker News (Who's Hiring)",
    kind: "PUBLIC_API",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 1500,
    accessRequirement: null,
    complianceNote:
      "Hacker News's own search API, operated by Algolia on HN's behalf and publicly documented. No key. The link on each post is the employer's own posting, so the application URL is the company's page rather than an aggregator's.",
    docsUrl: "https://hn.algolia.com/api",
  },
  {
    id: "arbeitnow",
    label: "Arbeitnow",
    kind: "PUBLIC_API",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1500,
    accessRequirement: null,
    complianceNote:
      "Documented free job-board API, 300 listings per page with cursor paging. robots.txt disallows nothing. Europe-weighted, which complements the US-heavy ATS boards.",
    docsUrl: "https://www.arbeitnow.com/api",
  },
  {
    id: "jobicy",
    label: "Jobicy",
    kind: "PUBLIC_API",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1500,
    accessRequirement: null,
    complianceNote:
      "Public API. Jobicy asks only that it is credited with a direct link and that apply buttons go to the original job URL from the feed. Both are structural here.",
    docsUrl: "https://jobi.cy/apidocs",
  },
  {
    id: "remotive",
    label: "Remotive",
    kind: "PUBLIC_API",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    /**
     * Four a day, exactly as Remotive asks. Their terms state "max. 4 times
     * a day" outright, so this interval is a condition of access rather
     * than a tuning choice — do not lower it.
     */
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    accessRequirement: null,
    complianceNote:
      "Public API. Terms require linking back to the Remotive URL, crediting Remotive as the source, not republishing onward, not gating listings behind signup, and at most 4 requests a day. All are met: the apply link is theirs, attribution is shown, and browsing is public.",
    docsUrl: "https://remotive.com/api-documentation",
  },
  {
    id: "devpost",
    label: "Devpost",
    kind: "PUBLIC_API",
    defaultOpportunityType: "HACKATHON",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1200,
    accessRequirement: null,
    complianceNote:
      "Unauthenticated JSON endpoint used by Devpost's own listing page. robots.txt disallows nothing for general agents; it blocks only a few named SEO/AI crawlers, none of which this is.",
    docsUrl: "https://devpost.com/hackathons",
  },
  {
    id: "mlh",
    label: "Major League Hacking",
    kind: "PUBLIC_API",
    defaultOpportunityType: "HACKATHON",
    group: "platform",
    enabledByDefault: true,
    // A season page changes a few times a week at most, and MLH is a small
    // non-profit. Twice a day is more than enough to stay current.
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 2000,
    accessRequirement: null,
    complianceNote:
      "Season pages publish complete schema.org/Event microdata — structured data intended to be read by machines. robots.txt allows / and disallows only account, admin, invite and promo-code paths; the season pages are not among them, and the file declares Content-Signal: search=yes, ai-input=yes. One request per season per sync.",
    docsUrl: "https://mlh.io/seasons",
  },
  {
    id: "devfolio",
    label: "Devfolio",
    kind: "PUBLIC_API",
    defaultOpportunityType: "HACKATHON",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 1200,
    accessRequirement: null,
    complianceNote:
      "Unauthenticated search endpoint used by Devfolio's own listing page. robots.txt disallows nothing. India-first hackathon coverage.",
    docsUrl: "https://devfolio.co/hackathons",
  },
  {
    id: "topcoder",
    label: "Topcoder",
    kind: "PUBLIC_API",
    // Paid design, development and data-science challenges. A different
    // thing again from a Codeforces round or a weekend hackathon, and the
    // only one of the three that pays.
    defaultOpportunityType: "COMPETITION",
    group: "platform",
    enabledByDefault: true,
    // Few challenges open at once and they run for days, so polling
    // harder than this would buy nothing.
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    accessRequirement: null,
    complianceNote:
      "Public unauthenticated reads on api.topcoder.com/v6/challenges, confirmed against the live service (the widely documented v5 path now 404s). Only GETs are made; writes would need an Auth0 token and none are attempted. Listings link back to the challenge on Topcoder.",
    docsUrl: "https://github.com/topcoder-platform/challenge-api-v6",
  },
  {
    id: "codeforces",
    label: "Codeforces",
    kind: "PUBLIC_API",
    // Competitive-programming rounds, not hackathons. Kept distinct so the
    // empty COMPETITION category stops hiding inside a full HACKATHON one.
    defaultOpportunityType: "COMPETITION",
    group: "platform",
    enabledByDefault: true,
    // Contests are announced days ahead and the list is small, so there is
    // nothing to gain from polling harder than this.
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    accessRequirement: null,
    complianceNote:
      "Official documented API at codeforces.com/apiHelp, unauthenticated for public methods. robots.txt allows all general agents (User-agent: * → Allow: /) with Content-Signal search=yes, use=reference; the named Disallow entries are model-training crawlers, which this is not. Free to enter and open worldwide, including India.",
    docsUrl: "https://codeforces.com/apiHelp",
  },
  {
    id: "internshala",
    label: "Internshala",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 4000,
    accessRequirement:
      "No public listings API. The site is behind Cloudflare bot protection and its terms prohibit automated collection. An official partnership or data licence is the only compliant route — and the one most worth pursuing, since Internshala carries the Indian fresher and internship listings this catalog is weakest on.",
    complianceNote:
      "Not implemented. Highest-value Indian source; needs a data partnership.",
  },
  {
    id: "foundit",
    label: "Foundit (formerly Monster India)",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 5000,
    accessRequirement:
      "No public API. Commercial data products exist via their enterprise sales; the consumer site is bot-protected.",
    complianceNote: "Not implemented. Licensed feed only.",
  },
  {
    id: "cutshort",
    label: "Cutshort",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 4000,
    accessRequirement:
      "Listings require an authenticated account. No public or partner API is documented.",
    complianceNote: "Not implemented.",
  },
  {
    id: "hirist",
    label: "Hirist",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 4000,
    accessRequirement:
      "Part of the Info Edge group, same posture as Naukri: commercial licence required, no public API.",
    complianceNote: "Not implemented. Licensed feed only.",
  },
  {
    id: "freshersworld",
    label: "Freshersworld",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 4000,
    accessRequirement:
      "No documented public API. Worth evaluating for a permitted feed — it is fresher-focused, which is exactly the gap in this catalog.",
    complianceNote: "Not implemented. Check robots.txt and terms before any work.",
  },
  {
    id: "apna",
    label: "Apna",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 4000,
    accessRequirement:
      "Mobile-first platform with no public web API. Listings are served to the app through authenticated endpoints.",
    complianceNote: "Not implemented.",
  },
  {
    id: "wellfound",
    label: "Wellfound (formerly AngelList Talent)",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 4000,
    accessRequirement:
      "The old AngelList public API was retired. Current access is through a partner programme; the public site requires login for most listings.",
    complianceNote: "Not implemented. Former API discontinued.",
  },
  {
    id: "instahyre",
    label: "Instahyre",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "No public API. Listings require login, and their terms prohibit automated extraction.",
    complianceNote: "Not implemented.",
  },
  {
    id: "naukri",
    label: "Naukri",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 5000,
    accessRequirement:
      "Naukri offers commercial data products via Info Edge. Requires a paid licence; the public site is bot-protected and its terms prohibit scraping.",
    complianceNote: "Not implemented. Licensed feed only.",
  },
];

/* -------------------------------------------------------------------------- */
/*  3. Discovery — find career pages, do not harvest listings directly        */
/* -------------------------------------------------------------------------- */

const DISCOVERY: SourceMeta[] = [
  {
    id: "serpapi",
    label: "SerpApi (discovery)",
    kind: "AUTHENTICATED_API",
    group: "discovery",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 1440,
    minRequestIntervalMs: 2000,
    accessRequirement:
      "Set SERPAPI_KEY. Used only to discover company career pages and their ATS, never to harvest listing content from search results.",
    complianceNote:
      "SerpApi is a licensed search API. Output feeds company discovery; listings are then fetched from the company's own ATS.",
    docsUrl: "https://serpapi.com/search-api",
  },
  {
    id: "reddit",
    label: "Reddit (discovery)",
    kind: "AUTHENTICATED_API",
    group: "discovery",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 2000,
    accessRequirement:
      "Set REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET. Reddit's API requires OAuth and a descriptive User-Agent, and its terms restrict redistribution of post content.",
    complianceNote:
      "Reads only permitted public listing threads for leads. Post bodies are not republished as listings; links are followed to the employer's own posting.",
    docsUrl: "https://www.reddit.com/dev/api",
  },
];

/* -------------------------------------------------------------------------- */
/*  4. Restricted platforms — authorized access only                          */
/* -------------------------------------------------------------------------- */

const RESTRICTED: SourceMeta[] = [
  {
    id: "linkedin",
    label: "LinkedIn",
    kind: "PLACEHOLDER",
    group: "restricted",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 1440,
    minRequestIntervalMs: 5000,
    accessRequirement:
      "Requires membership of the LinkedIn Talent Solutions / Jobs partner programme. There is no self-serve jobs API. Scraping is prohibited by their User Agreement and was litigated in hiQ v. LinkedIn.",
    complianceNote:
      "Not implemented and will not be implemented by scraping. Partner API only.",
    docsUrl: "https://learn.microsoft.com/en-us/linkedin/talent/",
  },
  {
    id: "indeed",
    label: "Indeed",
    kind: "PLACEHOLDER",
    group: "restricted",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 1440,
    minRequestIntervalMs: 5000,
    accessRequirement:
      "The Indeed Publisher API was retired. Current access is via an Indeed Partner agreement or their OAuth Job Sync API for employers. Both require approval.",
    complianceNote:
      "Not implemented. Indeed actively blocks automated access and its terms prohibit scraping.",
    docsUrl: "https://docs.indeed.com/",
  },
  {
    id: "glassdoor",
    label: "Glassdoor",
    kind: "PLACEHOLDER",
    group: "restricted",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 1440,
    minRequestIntervalMs: 5000,
    accessRequirement:
      "Glassdoor's partner API was discontinued for new applicants. Any access needs a direct commercial agreement.",
    complianceNote: "Not implemented. No compliant automated path exists today.",
  },
];

export const SOURCE_CATALOG: SourceMeta[] = [
  ...ATS,
  ...PLATFORMS,
  ...DISCOVERY,
  ...RESTRICTED,
];

export const SOURCE_META: Record<string, SourceMeta> = Object.fromEntries(
  SOURCE_CATALOG.map((s) => [s.id, s]),
);

export function sourcesByGroup(group: SourceMeta["group"]): SourceMeta[] {
  return SOURCE_CATALOG.filter((s) => s.group === group);
}

/** Sources with a working connector. */
export function implementedSources(): SourceMeta[] {
  return SOURCE_CATALOG.filter((s) => s.kind !== "PLACEHOLDER");
}

/** Labels for the Explore source filter. */
export function sourceLabels(): string[] {
  return implementedSources()
    .map((s) => s.label)
    .sort();
}
