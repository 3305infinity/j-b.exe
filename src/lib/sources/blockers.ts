/**
 * Why each source that is not live is not live — in detail, and dated.
 *
 * ## Why this is a table and not a sentence
 *
 * The old model had one flat set of "awaiting authorization" ids, which
 * flattened four genuinely different situations into one unactionable
 * label. A source that needs a free API key the operator can create in two
 * minutes sat beside one that would require a commercial licence, which sat
 * beside one that has no permitted access path at all. A reader could not
 * tell which of those they could fix, and neither could we.
 *
 * So every non-live source says four things: what exactly is in the way,
 * whether the code already exists, what the next action is, and whether
 * there is a compliant route to the same opportunities by other means.
 *
 * ## `checkedOn` is the point
 *
 * Access conditions change, and an audit note that is quietly three years
 * stale is worse than none — it reads with the same confidence as a fresh
 * one. Every entry records the date its robots.txt and terms were last read
 * against the live site, so a claim here can be re-tested rather than
 * believed.
 */

/** The states a source can be in when it is not producing listings. */
export type BlockedStatus =
  /** Code exists and is compliant; it needs credentials the operator can obtain. */
  | "configuration-required"
  /** A real, identified access path exists but needs the owner's permission. */
  | "partnership-required"
  /** No permitted access path was found: robots, terms or both forbid it. */
  | "blocked"
  /** Nothing is in the way except the work. */
  | "not-implemented";

export interface SourceBlocker {
  status: BlockedStatus;
  /** The specific thing in the way, stated so it can be checked. */
  reason: string;
  /** Whether a connector or discovery workflow already exists in this repo. */
  implemented: boolean;
  /** Environment variables required before this source can run. */
  requiredEnv?: readonly string[];
  /** What a human has to do next. Never "investigate" — an actual step. */
  nextAction: string;
  /** A compliant way to the same opportunities, where one exists. */
  alternativeRoute?: string;
  /** ISO date its robots.txt and terms were last read against the live site. */
  checkedOn: string;
}

/**
 * Checked on 2026-12-15 unless an entry says otherwise. Where a note
 * contradicts an older one in git history, the newer reading won: these
 * were re-fetched rather than carried forward.
 */
export const SOURCE_BLOCKERS: Record<string, SourceBlocker> = {
  /* ------------------------------------------------------------------ *
   * Configuration required — implemented, waiting on a key.
   * ------------------------------------------------------------------ */

  serpapi: {
    status: "configuration-required",
    reason:
      "The discovery connector is written and wired into the discovery queue: it searches for ATS-hosted boards, detects which ATS each is, probes the board to confirm it answers, and records a lead. It needs a SerpApi key to make any search at all.",
    implemented: true,
    requiredEnv: ["SERPAPI_KEY"],
    nextAction:
      "Create a SerpApi account and set SERPAPI_KEY. The free tier is enough to run discovery on a weekly cadence.",
    alternativeRoute:
      "Wikidata discovery needs no key and already finds company domains; ATS detection then runs identically.",
    checkedOn: "2026-12-15",
  },

  reddit: {
    status: "configuration-required",
    reason:
      "The OAuth discovery connector is written: it authenticates with the official API, reads public opportunity threads, extracts employer board links, verifies each board answers, and stores Reddit only as discovery provenance. It needs a registered app's client credentials.",
    implemented: true,
    requiredEnv: ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"],
    nextAction:
      "Register a script app at reddit.com/prefs/apps and set both variables. Reddit's free tier permits this use with a descriptive User-Agent.",
    checkedOn: "2026-12-15",
  },

  kaggle: {
    status: "configuration-required",
    reason:
      "Kaggle's competitions API is official, documented and free, and returns real competition metadata. It answers 401 without a token, and tokens belong to a signed-in account — so it runs on the operator's own credentials rather than on a public feed.",
    implemented: true,
    requiredEnv: ["KAGGLE_USERNAME", "KAGGLE_KEY"],
    nextAction:
      "Download kaggle.json from your Kaggle account settings and set KAGGLE_USERNAME and KAGGLE_KEY. Use your own account; do not borrow someone else's token.",
    checkedOn: "2026-12-15",
  },

  /* ------------------------------------------------------------------ *
   * Partnership required — a real path exists, permission does not.
   * ------------------------------------------------------------------ */

  internshiptracker: {
    status: "partnership-required",
    reason:
      "The data is published and trivially readable — data/listings.json on the default branch, 428 records, no key — and the LICENSE is what stands in the way, not the access. It reads: \"This repository is published so that students can view the internship listings. No license is granted to copy, modify, distribute, host, or use the source code, data or any part of this project, in whole or in part, without prior written permission from the copyright holder.\" That names the data and names hosting, which is exactly what ingesting it would be. A public repository is publication, not a licence, so this stays unread.",
    implemented: false,
    nextAction:
      "Write to the repository owner (Sarthak Mohite) asking for written permission to ingest data/listings.json, offering attribution and a link back on every listing. This is the most India-relevant of the three GitHub lists — 81 open internships, almost all in Bengaluru, Hyderabad, Pune and Chennai — so the permission is worth asking for.",
    alternativeRoute:
      "Their own LICENSE says listings link to the companies' official career pages, and each record names the ATS behind it: 43 Workday, 12 custom, 9 Eightfold, 6 Phenom, 5 Oracle HCM, 3 Lever, 2 SmartRecruiters, 1 Greenhouse across 34 employers. Company names are facts, not their compilation — so feeding those employers into the existing ATS board prober reaches the same vacancies from the employers' own boards, which the Lever, Greenhouse, Ashby and SmartRecruiters connectors already read.",
    checkedOn: "2026-12-17",
  },

  zapply: {
    status: "partnership-required",
    reason:
      "The data is good, the repositories are busy — zapplyjobs/Internships-2027 and zapplyjobs/New-Grad-Jobs-2027 both pushed within the hour this was checked — and the terms are what stand in the way. Their LICENSE defers to the README's \"Data & Reuse\" section, which grants free use including commercial, with link-back and credit, and then says: \"Do not resubmit the listings to third-party job aggregators or feeds.\" This product is a job aggregator. Ingesting their rows and republishing them in our catalogue is the thing that sentence refuses, so it stays unread. The restriction is on the compilation, not on the facts: company names and the employers' own posting URLs are not theirs to withhold, and nothing here depends on their file.",
    implemented: false,
    nextAction:
      "Open an issue on zapplyjobs/Internships-2027 asking whether ingesting the listings into an India-first discovery product counts as resubmission under their terms, offering the link-back and credit they ask for on every listing. Their own README invites it: \"Questions or a different use? Open an issue. We say yes more often than not.\"",
    alternativeRoute:
      "Their listings link to the employers' own postings, and those employers are reachable through the ATS connectors already running — Greenhouse, Lever, Ashby, SmartRecruiters, Workable and Recruitee. Feeding the company names into the existing board prober reaches the same vacancies from the employers' boards without touching their compilation.",
    checkedOn: "2026-12-20",
  },

  vanshlists: {
    status: "not-implemented",
    reason:
      "Nothing is withheld and nothing is blocked: vanshb03/Summer2027-Internships and vanshb03/New-Grad-2027 are MIT-licensed, actively maintained, and publish JSON at the same path and in the same shape as the Simplify lists, which the existing parser reads unchanged. They are not read because of what the file says. Every one of their 3,873 open listings rewrites `url` to a go.vansh.nyc short link — 2,946 and 927 respectively, with no exceptions — so the file carries no employer posting URL at all. A sampled link resolved through two redirects to shopify.com/careers, a careers index rather than the job. Storing those would break the application-URL rung of the dedupe ladder, route every reader's click through a third party, and replace a direct apply route with a worse one. The India-relevance pass separately places 0 of the 3,873 in India.",
    implemented: false,
    nextAction:
      "Nothing to do unless the lists change. Re-read `.github/scripts/listings.json` on either repository and check whether `url` still points at go.vansh.nyc; if it ever carries the employer's posting again, the existing Simplify parser reads this shape as-is and the source becomes a one-line registration.",
    alternativeRoute:
      "The same postings are already reachable: these lists cover the same US internship and new-grad territory as the two Simplify lists this project does read, from employer boards the ATS connectors also cover.",
    checkedOn: "2026-12-20",
  },

  itjayesh: {
    status: "not-implemented",
    reason:
      "The same failure as vanshlists, in a smaller list. itjayesh/fresher-jobs-india publishes a clean Markdown table the existing parser reads unchanged, and it is India-focused throughout — but every one of its 320 rows links to nextknock.in, the maintainer's own site, with utm_source=github&utm_medium=readme&utm_campaign=fresher-jobs-india appended. A sampled link returned 200 with no redirect at all: it is their job page, not a forwarder to the employer's. So the file carries no employer posting URL to store. The repository had also not been pushed for six weeks when this was checked, against daily pushes on the lists that were accepted.",
    implemented: false,
    nextAction:
      "Nothing to do unless the list changes. Re-read README.md and check whether the Apply column still resolves to nextknock.in; if it ever carries the employer's own posting, this becomes a feed definition in github-lists.ts and nothing more.",
    alternativeRoute:
      "The territory is covered: fresherflow and dreamwork are both India-focused, both link to the employer's own posting, and both are read.",
    checkedOn: "2026-12-21",
  },

  tivrin: {
    status: "not-implemented",
    reason:
      "Rejected on its data rather than its terms — it is MIT licensed and was pushed the day it was checked. All 310 rows link to tivrin.com and no employer URL appears anywhere in the row; a sampled row reads `| **Kotak Mahindra Bank** | Associate III-Application Developer | Telangana | See listing | Dec 16 | [Apply →](https://tivrin.com/jobs/associate-iii-...) |`, with the pay column printing \"See listing\" rather than a figure. The leading tables are category summaries (Category | Open Roles | Focus), not listings. Storing those links would route every reader through a third party and give the dedupe ladder nothing to match an employer posting on.",
    implemented: false,
    nextAction:
      "Re-read README.md and check whether an employer URL ever appears alongside the tivrin.com one. If it does, this is a feed definition in github-lists.ts, using the same ownHosts exclusion that already keeps lampzi.com and speedyapply.com out of the apply slot.",
    alternativeRoute:
      "Same as itjayesh: fresherflow and dreamwork cover India-focused fresher and internship listings with the employer's own apply route.",
    checkedOn: "2026-12-21",
  },

  hackerearth: {
    status: "partnership-required",
    reason:
      "Re-checked rather than assumed, and the earlier note was wrong about the mechanics. robots.txt is `Allow: /` with narrow disallows that do not cover the challenge pages, and an unauthenticated JSON endpoint at /chrome-extension/events/ returns real hackathons with titles, URLs, status and start and end timestamps. The blocker is the terms, which are readable and say: \"Except as expressly permitted by HackerEarth, You agree that the Services are to be accessed only for You or your company's own internal business purposes.\" Republishing listings in a public catalogue is not an internal business purpose.",
    implemented: false,
    nextAction:
      "Write to HackerEarth asking for express permission to index their public challenge feed, citing the open endpoint and their robots.txt. This is a one-sentence permission away from being the easiest competition source in the list.",
    alternativeRoute:
      "Hackathons that run on HackerEarth are usually announced by their own organisers too; those organiser pages carry the same registration link and are reachable without permission.",
    /*
     * Re-verified 2026-12-17, end to end rather than carried forward:
     * robots.txt unchanged, /chrome-extension/events/ still 200 JSON with
     * live hackathons, and the terms still carry the sentence quoted
     * above — which also says "not for resale or unauthorized
     * distribution to any third party", squarely covering a public
     * catalogue.
     */
    checkedOn: "2026-12-17",
  },

  unstop: {
    /*
     * Downgraded from `partnership-required` on 2026-12-17. The earlier
     * note recorded endpoints that "do return real JSON without
     * authentication"; they no longer do, so the blocker is now the
     * access control rather than the unreadable terms behind it.
     */
    status: "blocked",
    reason:
      "Their robots.txt still says `Allow: /api/public/*` — re-read today — but the endpoint under it no longer answers. /api/public/opportunity/search-result returns HTTP 403 from CloudFront for both opportunity=jobs and opportunity=internships, as does https://unstop.com/ itself, while https://unstop.com/jobs serves 200. So this is not a client-wide ban; it is a refusal aimed at the API. The permitted HTML page is no way round it either: it is a client-rendered shell with no JSON-LD, no __NEXT_DATA__ and no listing data at all. A robots.txt that grants what the server then refuses grants nothing, and the only remaining route is to find a client string the edge does not recognise, which is defeating an access control rather than using a public API.",
    implemented: false,
    nextAction:
      "Ask Unstop in writing for a data agreement or an allowance for an identified client, citing their own robots.txt line and the 403. Do not look for a User-Agent that gets through — that is the one thing their edge rule is there to stop.",
    alternativeRoute:
      "Competitions on Unstop are usually run by colleges and companies who also announce them on their own sites, and those pages carry the same registration link.",
    /*
     * Re-verified 2026-12-20 against all three opportunity types the
     * feed-expansion brief named, not just the two checked before:
     * opportunity=jobs, opportunity=internships and
     * opportunity=hackathons each return HTTP 403 from CloudFront
     * (118-byte nginx error body, `x-behaviour: api`). robots.txt still
     * carries `Allow: /api/public/*`. https://unstop.com/jobs and
     * /internships both serve 200 and both return the identical
     * 34,865-byte shell with zero JSON-LD blocks and no __NEXT_DATA__ —
     * the same client-rendered page, carrying no listings. Nothing has
     * changed; the status stands.
     */
    checkedOn: "2026-12-20",
  },

  buddy4study: {
    status: "partnership-required",
    reason:
      "Would be the single best scholarship source for Indian students, and the catalogue has zero scholarships. robots.txt is permissive, but the legal pages render client-side and return 101 bytes to an honest client, so the document that would grant or refuse permission cannot be fetched. Permissive robots plus unreadable terms is not consent: robots.txt governs crawling, not reuse.",
    implemented: false,
    nextAction:
      "Write and ask for permission, or for a feed. Their scholarship data is aggregated from public schemes, so a licence is plausible.",
    alternativeRoute:
      "The underlying schemes are published by the governments and universities that fund them; those issuers are the better source anyway because they are canonical.",
    checkedOn: "2026-12-15",
  },

  internshala: {
    status: "partnership-required",
    reason:
      "No public API or feed. Listings are served to the site's own front end and its terms forbid automated collection.",
    implemented: false,
    nextAction:
      "Approach Internshala about a partner or employer feed. They are the highest-value Indian internship source by volume.",
    alternativeRoute:
      "Employers posting there often run a Greenhouse, Lever or Ashby board as well; employer-first discovery reaches those directly.",
    checkedOn: "2026-12-11",
  },

  naukri: {
    status: "partnership-required",
    reason:
      "Commercial job board. Its terms forbid automated collection and its data is licensed, not published.",
    implemented: false,
    nextAction: "Commercial data licence, or nothing.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  linkedin: {
    status: "partnership-required",
    reason:
      "Automated collection is forbidden by the user agreement, and the Talent Solutions API is partner-gated.",
    implemented: false,
    nextAction:
      "LinkedIn partner programme. Not pursuable without a commercial relationship.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  indeed: {
    status: "partnership-required",
    reason:
      "The former public Publisher API was retired; access is now through a partner agreement, and scraping is explicitly forbidden.",
    implemented: false,
    nextAction: "Indeed partner programme.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  glassdoor: {
    status: "partnership-required",
    reason:
      "The public API was withdrawn. Remaining access is partner-only and the terms forbid automated collection.",
    implemented: false,
    nextAction: "Glassdoor partner programme.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  foundit: {
    status: "partnership-required",
    reason:
      "Commercial aggregator, formerly Monster India. No public feed; terms forbid automated collection.",
    implemented: false,
    nextAction: "Commercial data licence.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  instahyre: {
    status: "partnership-required",
    reason: "Listings are visible only to signed-in candidates.",
    implemented: false,
    nextAction:
      "Ask about an employer or partner feed. Automating a candidate login is not an option.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  wellfound: {
    status: "partnership-required",
    reason:
      "Formerly AngelList Talent. The public API was withdrawn and listings now sit behind a signed-in session.",
    implemented: false,
    nextAction: "Ask about partner access.",
    alternativeRoute:
      "Startups listed there frequently run Greenhouse, Lever or Ashby boards.",
    checkedOn: "2026-12-11",
  },

  cutshort: {
    status: "partnership-required",
    reason: "Listings require a signed-in account; no public feed.",
    implemented: false,
    nextAction: "Ask about partner access.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  hirist: {
    status: "partnership-required",
    reason:
      "Technology-focused Indian board with no public API; terms forbid automated collection.",
    implemented: false,
    nextAction: "Ask about partner access.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  apna: {
    status: "partnership-required",
    reason: "App-first platform. No public web API; terms forbid automation.",
    implemented: false,
    nextAction: "Ask about partner access.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  acciojob: {
    status: "partnership-required",
    reason:
      "Placement programme rather than a public board; opportunities are shown to enrolled students.",
    implemented: false,
    nextAction: "Ask about partner access.",
    alternativeRoute: "Employer-first discovery through company career pages.",
    checkedOn: "2026-12-11",
  },

  /* ------------------------------------------------------------------ *
   * Blocked — no permitted path found.
   * ------------------------------------------------------------------ */

  hackerrank: {
    status: "blocked",
    reason:
      "Two halves, blocked for two different reasons. Contests: robots.txt still disallows /contests/ and /rest/, allowing only the bare /contests index — and that index is a 204 KB client-rendered shell whose one contest link, /contests/archived, points straight back into the disallowed prefix, so honouring robots.txt leaves nothing to read. Jobs: there is no public job board to integrate. Their sitemap index resolves to 247 URLs that are entirely marketing, blog and FAQ pages, with no listing of any kind, and every \"hiring\" URL is a product page for their assessment software. HackerRank sells screening tools to employers; it does not publish vacancies to candidates.",
    implemented: false,
    nextAction:
      "Nothing to build, and nothing to ask for on the jobs side — the product does not exist. Revisit contests only if HackerRank publishes a feed or relaxes robots.txt.",
    alternativeRoute:
      "Codeforces is already live and covers competitive programming contests under a permissive API, and Devpost, MLH, Devfolio and Hack Club cover hackathons.",
    checkedOn: "2026-12-17",
  },

  daad: {
    status: "blocked",
    reason:
      "Re-checked on the live robots.txt. The canonical scholarship-database path is allowed, but it is a client-rendered shell: the data comes from /app/bsa/api/, and /app/bsa/api/ along with every /app-* path is disallowed. Honouring robots.txt leaves an empty page to ingest.",
    implemented: false,
    nextAction:
      "Ask DAAD whether they publish a dataset or feed of the Stipendiendatenbank. Do not read /app-* paths.",
    alternativeRoute:
      "German universities publish their own funded positions, and those pages are not excluded.",
    checkedOn: "2026-12-15",
  },

  hiringcafe: {
    status: "blocked",
    reason:
      "robots.txt allows /job/ and /jobs/ and the site publishes six sitemaps, but the server answers 403 to an honestly-identified client on those same allowed paths — including the terms page itself. The terms cannot be read, and reaching the content would mean presenting as a browser, which is working around a technical control rather than honouring a published one.",
    implemented: false,
    nextAction:
      "Nothing to build. The alternative below is better and needs no permission.",
    alternativeRoute:
      "HiringCafe aggregates employers' own ATS boards, and those boards are already reachable directly through the Greenhouse, Ashby, Lever and SmartRecruiters connectors.",
    checkedOn: "2026-12-11",
  },

  /* ------------------------------------------------------------------ *
   * Not implemented — only the work is missing.
   * ------------------------------------------------------------------ */

  /*
   * The one source in this table where robots.txt and the contract
   * disagree, which is why the contract was read before any code was
   * written. Technically this is the easiest Indian fresher source to
   * build; legally it is closed.
   */
  freshersworld: {
    status: "partnership-required",
    reason:
      "The Terms of Use prohibit it in terms, regardless of what robots.txt allows. Section 'No Disruption' forbids users to \"introduce software or automated agents to the Services, or access the Service so as to ... strip or mine data from the Services\", and 'Ownership and Restrictions' forbids users to \"reproduce, modify, publish, transmit, distribute ... or create derivative works based on the Services or the Freshersworld Content\" — where the agreement defines Content as \"any work of authorship or information, including Jobs, Company Profiles\". Ingesting listings is named twice over. robots.txt is in fact permissive (`Allow:/`) and a sitemap index at /sitemap-index.xml publishes clean per-job URLs carrying stable numeric ids, so a connector would be straightforward to write — which is exactly why this entry matters. A crawl directive is not a licence, and the licence here says no.",
    implemented: false,
    nextAction:
      "Approach Freshersworld for a content or API agreement. Nothing should be built against the site until one exists, including from the sitemap.",
    alternativeRoute:
      "Indian fresher and internship hiring is reachable without them: resolve employers to their own careers pages and ATS boards, which is already how the Greenhouse, Lever, Recruitee, Ashby and SmartRecruiters connectors work. Employer names can be discovered from public listings without reproducing those listings — a company name is a fact, not protected content — and the opportunity is then ingested first-hand from the employer, which also gives a better application URL than an aggregator would.",
    checkedOn: "2026-12-15",
  },
};
