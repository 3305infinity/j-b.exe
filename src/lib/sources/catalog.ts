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
  /**
   * Trust this source's own ids; do not merge its listings with each other.
   *
   * Deduplication is tuned for job boards, and all three of its heuristics
   * misfire on a programme portal. The National Scholarship Portal was the
   * case that proved it — twenty-six distinct government schemes became
   * one listing:
   *
   *  - **Application URL.** Every NSP scheme is applied for through the
   *    same page, so a shared URL identifies the portal, not the
   *    opportunity.
   *  - **Title.** `titleKey` strips parenthesised qualifiers and anything
   *    after " - ", because on a job board those are noise like
   *    "(Remote)". On a scheme name they are the whole distinction:
   *    "AICTE - Pragati Scholarship Scheme ... (Technical Degree)" and
   *    the Diploma variant both reduce to "aicte".
   *  - **Canonical slug.** It truncates the title at 60 characters, and
   *    these scheme names differ only after that.
   *
   * None of those is wrong for the boards they were written for, so the
   * fix is not to weaken them globally — greenhouse alone relies on URL
   * matching to merge 3,151 multi-location postings. Instead a portal
   * declares that its own external ids are authoritative, and its
   * listings are never matched against each other.
   *
   * They are still indexed by slug and title, so a *different* publisher
   * carrying the same scheme can still merge into it.
   */
  selfIdentifying?: boolean;
  /** Which group this belongs to in the admin dashboard. */
  group: "ats" | "platform" | "discovery" | "restricted";
  /** Enabled by default when the registry is first seeded. */
  enabledByDefault: boolean;
  defaultSyncIntervalMinutes: number;
  /** Minimum gap between HTTP calls for this source. */
  minRequestIntervalMs: number;
  /**
   * Per-board ceiling on items read in one run, when the registry is first
   * seeded. Omitted for sources that should read a board in full; set only
   * where an unattended run would otherwise reach further than a human has
   * inspected. An operator can raise it afterwards — seeding never
   * overwrites the stored value.
   */
  defaultMaxItemsPerRun?: number;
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
    id: "workday",
    defaultOpportunityType: "FULL_TIME",
    label: "Workday",
    kind: "PUBLIC_API",
    group: "ats",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    /*
     * Much slower than the other ATS connectors, and measured rather than
     * chosen. A Workday board is many requests rather than one — up to ten
     * pages for the India pass, ten more for the general one, and the
     * detail budget on top.
     *
     * Workday throttles per tenant across a window, not per request, and
     * the budget is small. A burst of eight POSTs two seconds apart
     * answered 200 every time; the next request after two full board
     * syncs answered 429 on the first attempt. That it is the tenant and
     * not our address was settled by one run in which Adobe, NVIDIA and
     * PayPal all answered 429 while Salesforce, Cisco and Mastercard
     * answered 200 seconds apart — the three that failed were the three
     * that had been probed most.
     *
     * It sends no `Retry-After` with the 429, so there is nothing to
     * respect and the client falls back to exponential backoff.
     *
     * That backoff works — both pilot boards completed with 200 listings
     * each while retrying — but a board that spends its retries fails the
     * sync, so the spacing is set wide enough to stay under the limit
     * rather than to keep recovering from it.
     */
    minRequestIntervalMs: 5000,
    /** Matches the connector's own per-board cap. */
    defaultMaxItemsPerRun: 200,
    accessRequirement: null,
    complianceNote:
      "Each tenant's public career site, read through the same unauthenticated endpoint the site's own front end calls: POST /wday/cxs/{tenant}/{site}/jobs. No login, no key, no robots-disallowed path. Verified live on 2026-12-21 against six tenants. Boards are validated before being enabled, and the stored apply route is the tenant's own posting page. Workday will not page past 2,000 results, so a board at that ceiling is recorded as truncated rather than claimed complete.",
    docsUrl: "https://www.workday.com/en-us/products/talent-management/recruiting.html",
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
  {
    id: "careers",
    defaultOpportunityType: "FULL_TIME",
    label: "Employer careers sites",
    /*
     * Not an API. Each board here is one employer publishing its own
     * vacancies in a form meant for machines to read — JSON-LD, a jobs
     * sitemap, or a feed — which is what a syndication feed is, even
     * when it is served as part of a marketing site.
     */
    kind: "SYNDICATION_FEED",
    group: "ats",
    /*
     * Enabled, but inert until an employer board exists. Boards are
     * created only by the careers discovery flow, and only for an
     * employer with an approved access policy, so enabling the source
     * widens nothing by itself.
     */
    enabledByDefault: true,
    /*
     * Slower than the ATS APIs. A company site is not built to be
     * polled, and its vacancies change far less often than a job board's.
     */
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    /*
     * An employer sitemap can list five figures of postings, and the
     * scheduler runs unattended. Seeding the cap at the size of the
     * reviewed pilot keeps an automatic run from reaching further than
     * anyone has looked; raising it is a deliberate operator decision.
     */
    defaultMaxItemsPerRun: 15,
    accessRequirement: null,
    complianceNote:
      "One board per employer, each separately approved in crawler/employer-policies.ts. Approval requires the employer to publish JobPosting JSON-LD, a jobs sitemap or a feed — publication intended for machines — plus a robots.txt that does not disallow those paths and no term of use prohibiting automated access. A permissive robots.txt alone is never treated as permission, and an unapproved employer cannot be fetched at all.",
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
      "A data agreement with Unstop, or an edge rule that lets an identified client through. Their robots.txt advertises `Allow: /api/public/*`, but the opportunity-search endpoint under that path answers HTTP 403 from CloudFront — so the permission and the access disagree, and the access is what decides.",
    complianceNote:
      "Not implemented. Re-checked 2026-12-17: /api/public/opportunity/search-result returns 403 for both opportunity=jobs and opportunity=internships, and https://unstop.com/ is 403 too, while https://unstop.com/jobs serves 200. That page is a client-rendered shell carrying no listing data — no JSON-LD, no __NEXT_DATA__ — so the only route to the data is the endpoint they refuse. Finding a client string that gets past the block would be defeating an access control, not using a public API.",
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
      "Express written permission from HackerEarth. Nothing technical is in the way, which is what makes this one worth asking for: their terms are the whole blocker.",
    complianceNote:
      "Not implemented. Re-checked 2026-12-17: robots.txt is `Allow: /` with disallows that do not touch the challenge pages, and /chrome-extension/events/ returns 200 JSON with live hackathons — title, URL, status, start and end timestamps. The terms are readable and decide it: \"Except as expressly permitted by HackerEarth, You agree that the Services are to be accessed only for You or your company's own internal business purposes and not for resale or unauthorized distribution to any third party.\" Republishing their listings in a public catalogue is distribution to third parties.",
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
      "Nothing to obtain for jobs — HackerRank does not run a public job board. For contests, a change to their robots.txt or a published feed.",
    complianceNote:
      "Not implemented, and the two halves fail for different reasons. Re-checked 2026-12-17: robots.txt disallows /contests/ and /rest/, allowing only the bare /contests index, which is a 204 KB client-rendered shell whose single contest link points into the disallowed prefix. Jobs do not exist to integrate: their sitemap index resolves to 247 marketing, blog and FAQ pages with no listings of any kind, and the \"hiring\" URLs are product pages for their assessment software.",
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
    id: "fssai",
    label: "FSSAI Internship Scheme",
    kind: "PUBLIC_API",
    defaultOpportunityType: "INTERNSHIP",
    group: "platform",
    enabledByDefault: true,
    /**
     * Every six hours. The intake is a nine-day window that can be closed
     * early, and this is the employer's own portal rather than a third
     * party's, so checking it often is both cheap and the point.
     */
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 3000,
    accessRequirement: null,
    /**
     * One listing per quarterly intake, all sharing the one application
     * URL — so the URL step of deduplication has to stand down, exactly as
     * it does for the National Scholarship Portal. Without this, the
     * April intake would merge into the January one.
     */
    selfIdentifying: true,
    complianceNote:
      "Public JSON endpoint behind FSSAI's own internship portal, read unauthenticated as the portal itself does. No robots.txt on the host; fssai.gov.in's disallows only search paths. The application flow is CAPTCHA-protected and is not touched — only the public listing metadata is read.",
    docsUrl: "https://sites.fssai.gov.in/internship/",
  },
  {
    id: "hackclub",
    label: "Hack Club Hackathons",
    kind: "PUBLIC_API",
    defaultOpportunityType: "HACKATHON",
    group: "platform",
    enabledByDefault: true,
    /*
     * Twice a day. The directory holds roughly 900 events but only about a
     * dozen are ahead of today at any time, so there is little to gain
     * from asking more often — and Hack Club is a non-profit.
     */
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 2000,
    accessRequirement: null,
    complianceNote:
      "Documented public API, no key. Hack Club asks for attribution, which is structural here: the apply link is the organiser's own site and the directory is credited on each listing.",
    docsUrl: "https://hackathons.hackclub.com/api",
  },
  {
    id: "remoteok",
    label: "Remote OK",
    kind: "PUBLIC_API",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    accessRequirement: null,
    /**
     * Their terms are carried in the feed's own first element and are a
     * condition of access, not a courtesy: "Please link back (with follow,
     * and without nofollow!) to the URL on Remote OK and mention Remote OK
     * as a source... If you do not we'll have to suspend API access."
     *
     * The follow requirement binds the UI as much as the connector — a
     * template that adds `rel="nofollow"` to these links breaks the terms.
     */
    complianceNote:
      "Public feed, no key. Terms require crediting Remote OK and linking back to the Remote OK URL with a followed link. Both are met: externalUrl is their listing and the source is shown on every listing. Links to Remote OK must not carry rel=nofollow.",
    docsUrl: "https://remoteok.com/api",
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
    id: "nsp",
    label: "National Scholarship Portal (Government of India)",
    kind: "PUBLIC_API",
    // The whole point of adding it: SCHOLARSHIP was at zero, and no
    // employment board can structurally carry a government scheme.
    defaultOpportunityType: "SCHOLARSHIP",
    // Every scheme is applied for through the one portal page, so the
    // application URL identifies NSP rather than the scholarship.
    selfIdentifying: true,
    group: "platform",
    enabledByDefault: true,
    // Scheme windows are published months ahead and change a few times a
    // year. Twice a day is already generous for a government portal.
    defaultSyncIntervalMinutes: 720,
    // A public service for students, not a CDN. Deliberately slow.
    minRequestIntervalMs: 5000,
    accessRequirement: null,
    complianceNote:
      "Checked 2026-12-15: the host serves no robots.txt (404), so nothing is excluded by one. Its copyright policy forbids reproducing content without permission but expressly allows another website to refer to it \"if the source is appropriately acknowledged\" — so this records only published facts (scheme name, administering ministry, stated dates, NSP's own links), writes its own descriptions rather than copying NSP's prose, and credits NSP on every listing.",
    docsUrl: "https://scholarships.gov.in/All-Scholarships",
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

  /* ------------------------------------------------------------------ *
   * Curated lists published as JSON in public GitHub repositories.
   *
   * A repository is not an API, but these three publish the exact file
   * their own README renders from, which is a feed by any other name:
   * one request, no key, no pagination. What separates them is not
   * technical — it is whether their authors permit the use.
   * ------------------------------------------------------------------ */

  {
    id: "simplifyinternships",
    label: "Summer 2027 Internships (GitHub)",
    kind: "SYNDICATION_FEED",
    defaultOpportunityType: "INTERNSHIP",
    group: "platform",
    /*
     * On since 2026-12-20, by the catalogue owner's decision, with the
     * cost measured rather than estimated: of 5,153 open listings, the
     * India-relevance pass places 0 in India and 0 as remote-open-to-
     * India. Enabling this adds reach at companies whose boards we do
     * not read, and adds it almost entirely outside India.
     *
     * Recorded because the previous note said the opposite and the
     * reasoning has not changed — only the decision. Turn it back off by
     * flipping this flag; nothing about the connector changes either way.
     */
    enabledByDefault: true,
    /** The maintainers update daily; Simplify's own scrape runs hourly. */
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    /*
     * One request returns the whole list, so there is no per-item cost to
     * reading all of it — and close-missing can only judge a listing
     * absent when the run saw the complete picture. The cap is headroom
     * over the current open count, not a sample.
     */
    defaultMaxItemsPerRun: 8000,
    accessRequirement: null,
    complianceNote:
      "Public repository with no LICENSE file and no stated restriction on reuse; the README's own words are \"Use this repo to share and keep track of Summer 2027 tech internships\". Read as a single raw.githubusercontent.com request for the JSON the project publishes, at the documented path — no scraping of the rendered page and no GitHub API token. Each listing credits the list and links to the employer's own posting, which is the only apply route stored.",
    docsUrl: "https://github.com/SimplifyJobs/Summer2027-Internships",
  },
  {
    id: "simplifynewgrad",
    label: "New Grad Positions (GitHub)",
    kind: "SYNDICATION_FEED",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    /** On since 2026-12-20. Measured: 1 of 3,048 open listings names India. */
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    defaultMaxItemsPerRun: 6000,
    accessRequirement: null,
    complianceNote:
      "Public repository with no LICENSE file and no stated restriction on reuse. Read as a single raw.githubusercontent.com request for the JSON the project publishes, at the documented path. Each listing credits the list and links to the employer's own posting, which is the only apply route stored.",
    docsUrl: "https://github.com/SimplifyJobs/New-Grad-Positions",
  },
  {
    id: "speedyapply",
    label: "2027 SWE College Jobs (GitHub)",
    kind: "SYNDICATION_FEED",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    /** The maintainers push several times a day. */
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    /*
     * Two files, and only the rows naming an Indian location are taken —
     * 156 of 1,436 international rows at the time of writing. The cap is
     * headroom over that, not a sample: close-missing can only judge a
     * listing absent when the run saw the whole picture.
     */
    defaultMaxItemsPerRun: 1000,
    accessRequirement: null,
    complianceNote:
      "Public repository with no LICENSE file and no stated restriction on reuse in its README — the same posture as the Simplify lists. Read as two raw.githubusercontent.com requests for the Markdown the project publishes. Only rows that state an Indian location are taken, each credits the list, and the stored apply route is the employer's own posting; the list's own links are never stored as an application URL. Checked 2026-12-20.",
    docsUrl: "https://github.com/speedyapply/2027-SWE-College-Jobs",
  },
  {
    id: "lampzi",
    label: "New Grad Jobs India (GitHub)",
    kind: "SYNDICATION_FEED",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    /** One README carrying roughly 130 India roles. */
    defaultMaxItemsPerRun: 500,
    accessRequirement: null,
    complianceNote:
      "Public repository with no LICENSE file and no stated restriction on reuse in its README. Read as a single raw.githubusercontent.com request for the README the project publishes. Each listing credits the list; the stored apply route is the employer's own posting, and lampzi.com's own 'save' links are excluded by host so they can never become one. Checked 2026-12-20.",
    docsUrl: "https://github.com/lampzi/New-Grad-Jobs-India",
  },
  {
    id: "fresherflow",
    label: "India Jobs and Internships (GitHub)",
    kind: "SYNDICATION_FEED",
    defaultOpportunityType: "FULL_TIME",
    group: "platform",
    enabledByDefault: true,
    /** Rebuilt daily by the project's own workflow. */
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    /*
     * 310 records, of which 145 are open — the rest the list has already
     * marked closed. The cap is headroom over the whole file rather than
     * over the open half, because close-missing can only judge a listing
     * absent when the run saw the whole picture.
     */
    defaultMaxItemsPerRun: 500,
    accessRequirement: null,
    complianceNote:
      "Public repository with no LICENSE file and no stated restriction on reuse; its README links data/jobs.json itself as the project's data endpoint, which is the file read here, as a single raw.githubusercontent.com request. The only audited list that states closure: records it marks EXPIRED are skipped rather than ingested as open. Each listing credits the list, and the stored apply route is the employer's own posting. Checked 2026-12-21.",
    docsUrl: "https://github.com/FresherFlow/India-Jobs-Internships",
  },
  {
    id: "dreamwork",
    label: "Open Tech Internships 2027 (GitHub)",
    kind: "SYNDICATION_FEED",
    defaultOpportunityType: "INTERNSHIP",
    group: "platform",
    enabledByDefault: true,
    defaultSyncIntervalMinutes: 360,
    minRequestIntervalMs: 2000,
    /*
     * The international file carries 1,522 records across 70 countries,
     * of which 94 state India. The cap covers the whole file because the
     * India filter runs after the read, not before it.
     */
    defaultMaxItemsPerRun: 500,
    accessRequirement: null,
    complianceNote:
      "MIT licensed (Copyright (c) 2026 Dreamwork). Read as a single raw.githubusercontent.com request for data/international-listings.json, which the project publishes alongside the rendered country files. Chosen over international/india.md because each record carries an ISO locationCountryCode the record itself states, where the Markdown file states only which file a row was filed under. Each listing credits the list and the MIT grant; the stored apply route is the employer's own posting. Checked 2026-12-21.",
    docsUrl: "https://github.com/dreamworkhq/Open-Tech-Internships-2027",
  },
  {
    id: "itjayesh",
    label: "Fresher Jobs India (GitHub)",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "Nothing to obtain. The repository is public, carries no LICENSE restricting reuse, and publishes a clean Markdown table the existing parser reads unchanged. It is not read because of what the rows link to, not because of any gate.",
    complianceNote:
      "Not implemented: the list carries no employer links to ingest. Checked 2026-12-21 — all 320 rows point at nextknock.in with utm_source=github, and a sampled link resolved with no redirect to the maintainer's own job page rather than the employer's posting. Storing those would break the application-URL rung of the dedupe ladder and give the reader a worse apply route than the one we already hold. The repository had also not been pushed for six weeks. Reconsider if the rows ever carry the employer's own URL.",
    docsUrl: "https://github.com/itjayesh/fresher-jobs-india",
  },
  {
    id: "tivrin",
    label: "India Fresher Off-Campus Jobs 2026 (GitHub)",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "Nothing to obtain. MIT licensed and actively pushed, so the terms grant everything needed; the obstacle is that the rows carry no employer URL to store.",
    complianceNote:
      "Not implemented, for the same reason as itjayesh. Checked 2026-12-21 — all 310 rows point at tivrin.com and no employer URL appears anywhere in the row; the pay column reads \"See listing\" rather than a figure. MIT licensed and actively pushed, so the blocker is the data rather than the terms. Reconsider if the rows ever carry the employer's own URL.",
    docsUrl: "https://github.com/Tivrin/india-fresher-off-campus-jobs-2026",
  },
  {
    id: "zapply",
    label: "Zapply internship & new-grad lists (GitHub)",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "Written permission from Zapply. Their README's \"Data & Reuse\" section grants free use including commercial, with link-back and credit, but then says: \"Do not resubmit the listings to third-party job aggregators or feeds.\" This product is a job aggregator, so ingesting and republishing their rows is the thing that sentence refuses. The same section says \"Questions or a different use? Open an issue. We say yes more often than not\" — that is the route, and it has not been taken.",
    complianceNote:
      "Not implemented, by choice rather than for want of a parser. Checked 2026-12-20: zapplyjobs/Internships-2027 and zapplyjobs/New-Grad-Jobs-2027 are both active and well maintained, and their data is good. The blocker is a term, not a technical one.",
    docsUrl: "https://github.com/zapplyjobs/Internships-2027",
  },
  {
    id: "vanshlists",
    label: "vanshb03 internship & new-grad lists (GitHub)",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    accessRequirement:
      "Nothing to obtain. The repositories are MIT-licensed, actively maintained, and publish JSON in the same shape as the Simplify lists at the same path — the access is fine and the schema parses. They are not read because of what the file contains.",
    complianceNote:
      "Not implemented, on evidence. Checked 2026-12-20: all 3,873 open listings across vanshb03/Summer2027-Internships and vanshb03/New-Grad-2027 publish `url` as a go.vansh.nyc short link rather than the employer's posting — 2,946 and 927 of each, with no exceptions. A sampled link resolved through two redirects to shopify.com/careers, a careers index rather than the job. Storing those would break the application-URL rung of the dedupe ladder, route every reader's click through a third party, and hand them a worse apply route than the one already held. Separately, the India-relevance pass places 0 of the 3,873 in India. Revisit if the lists ever publish the employer URL.",
    docsUrl: "https://github.com/vanshb03/Summer2027-Internships",
  },
  {
    id: "internshiptracker",
    label: "Internship Tracker (GitHub)",
    kind: "PLACEHOLDER",
    group: "platform",
    enabledByDefault: false,
    defaultSyncIntervalMinutes: 720,
    minRequestIntervalMs: 3000,
    /*
     * The most India-relevant of the three by a distance — 81 open
     * internships, almost all in Bengaluru, Hyderabad, Pune and Chennai —
     * and the one that may not be read. Its LICENSE withholds permission
     * in terms that name the data specifically, so a public repository
     * here is publication, not a licence.
     */
    accessRequirement:
      "Written permission from the copyright holder. The repository's LICENSE grants no right to use its data: \"No license is granted to copy, modify, distribute, host, or use the source code, data or any part of this project, in whole or in part, without prior written permission from the copyright holder.\"",
    complianceNote:
      "Not implemented, by choice rather than for want of a parser. The listings are reachable without their file: the repository states that every listing links to the company's own career page, and its own records name the ATS behind each one, so the same opportunities are available from the employers' boards the ATS connectors already read.",
    docsUrl: "https://github.com/Sarthzk/internship-tracker",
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
