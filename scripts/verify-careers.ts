/**
 * Employer career-page discovery, extraction and India relevance.
 *
 *     npm run verify:careers
 *
 * Runs against a scripted `fetch` and the in-memory store. Nothing here
 * touches the network or the database.
 *
 * The subject is the step that is new in Gate 4: reading an employer's
 * own website instead of an ATS API. Two things go wrong there and both
 * go wrong quietly. The first is attribution — a domain that merely
 * *looks* like a company's, and listings filed under a name that is not
 * theirs. The second is incompleteness — a careers page whose listings
 * are drawn by JavaScript returns a perfectly valid, perfectly empty
 * document, and an empty document is what retires live listings. Most of
 * what follows is about refusing both.
 */
import "dotenv/config";

import {
  approveEmployer,
  approvedEmployers,
  employerApproval,
  employerPolicyFor,
  resetRuntimeApprovals,
} from "../src/server/crawler/employer-policies";
import { authorize, AuthorizationError } from "../src/server/crawler/authorization";
import { CrawlDeniedError } from "../src/server/crawler/gated-fetch";
import { extractMicrodata } from "../src/server/crawler/extractors";
import {
  atsLinksIn,
  candidateDomains,
  CAREERS_PATHS,
  declaredFeeds,
  discoverCompanyCareers,
  inspectCareersPage,
  isMachineReadable,
  jobLinksIn,
  jobSitemapsFrom,
  looksLikeOnePosting,
  parseRobots,
  verifyDomainOwnership,
} from "../src/server/discovery/careers";
import {
  approveFromDiscovery,
  careersLeadFrom,
  employerSlug,
  loadEmployerApprovals,
} from "../src/server/discovery/careers-leads";
import { evaluateLead, promotionGuard } from "../src/server/discovery/leads";
import { careersConnector, canonicalUrl } from "../src/server/ingestion/connectors/careers";
import { buildIndex, findDuplicate, indexJob } from "../src/server/ingestion/dedupe";
import { createHttpClient } from "../src/server/ingestion/http";
import { classifyIndiaRelevance, tallyRelevance } from "../src/server/ingestion/india-relevance";
import { normalizeBatch } from "../src/server/ingestion/normalize";
import { runSync } from "../src/server/ingestion/pipeline";
import { MemoryIngestionStore } from "../src/server/ingestion/store/memory-store";
import type { ConnectorLogger } from "../src/server/ingestion/types";

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

const silent: ConnectorLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

const JOB_LD = (title: string, url: string, location: string) =>
  JSON.stringify({
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title,
    url,
    description: "<p>Build things. Own outcomes.</p>",
    datePosted: "2026-12-01",
    hiringOrganization: { "@type": "Organization", name: "Pallavi Labs" },
    jobLocation: {
      "@type": "Place",
      address: { "@type": "PostalAddress", addressLocality: location, addressCountry: "India" },
    },
  });

function page(body: string, title = "Careers at Pallavi Labs") {
  // The description echoes the title rather than naming a fixed company:
  // a hard-coded name here would confirm every fixture domain as that
  // company's, which is precisely the mistake these tests exist to catch.
  return `<!doctype html><html><head><title>${title}</title>
<meta name="description" content="${title}."></head>
<body><h1>Open roles</h1>${body}</body></html>`;
}

/**
 * Run `fn` with the global `fetch` scripted.
 *
 * The careers connector builds its own gated client on purpose — see its
 * header — so it never sees an injected `http`. Scripting the global is
 * the only way to exercise it, and the only way these tests stay honest
 * about the fact that the gate cannot be bypassed from outside.
 */
async function withFetch<T>(
  pages: Record<string, string>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = globalThis.fetch;
  globalThis.fetch = scriptedFetch(pages);
  try {
    return await fn();
  } finally {
    globalThis.fetch = saved;
  }
}

/** A site that publishes JobPosting JSON-LD on its careers page. */
function structuredSite(): Record<string, string> {
  return {
    "https://pallavilabs.com/": page("<p>We are Pallavi Labs.</p>", "Pallavi Labs"),
    "https://pallavilabs.com/robots.txt": "User-agent: *\nDisallow: /admin\nSitemap: https://pallavilabs.com/sitemap.xml\n",
    "https://pallavilabs.com/careers": page(
      `<script type="application/ld+json">${JOB_LD("Backend Engineer", "https://pallavilabs.com/careers/backend-engineer", "Bengaluru")}</script>
       <script type="application/ld+json">${JOB_LD("Data Analyst", "https://pallavilabs.com/careers/data-analyst", "Pune")}</script>`,
    ),
  };
}

/** A scripted fetch over a fixed map of URL -> body. */
function scriptedFetch(pages: Record<string, string>, log?: string[]) {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    log?.push(url);
    const body = pages[url] ?? pages[url.replace(/\/$/, "")];
    if (body === undefined) {
      return new Response("not found", { status: 404 });
    }
    const type = body.trimStart().startsWith("<?xml") || /<urlset|<sitemapindex|<rss|<feed/i.test(body)
      ? "application/xml"
      : url.endsWith(".txt")
        ? "text/plain"
        : "text/html";
    return new Response(body, { status: 200, headers: { "content-type": type } });
  }) as unknown as typeof fetch;
}

function client(pages: Record<string, string>, log?: string[]) {
  return createHttpClient({
    minIntervalMs: 0,
    maxRetries: 0,
    fetchImpl: scriptedFetch(pages, log),
  });
}

/* ------------------------------------------------------------------ *
 * 1. Official-domain validation
 * ------------------------------------------------------------------ */

async function domainValidation() {
  section("A domain belongs to a company only when the page says so");

  const own = `<html><head><title>Zepto — 10 minute delivery</title></head><body>© 2026 Zepto</body></html>`;
  check(
    "a page whose title names the company confirms the domain",
    verifyDomainOwnership("Zepto", own).ok,
  );

  const parked = `<html><head><title>Buy this domain</title></head><body>This domain may be for sale.</body></html>`;
  const parkedVerdict = verifyDomainOwnership("Zepto", parked);
  check(
    "a parked domain is not confirmed, however well the name fits the URL",
    !parkedVerdict.ok,
    parkedVerdict.ok ? "" : parkedVerdict.reason.slice(0, 60),
  );

  /*
   * The meesho.in case: a parking page is assembled from the very name
   * you searched for, so it passes a name test while belonging to nobody.
   */
  const forSale = `<html><head><title>meesho.in - This website is for sale! - meesho Resources and Information.</title></head><body>Buy this domain.</body></html>`;
  const forSaleVerdict = verifyDomainOwnership("Meesho", forSale);
  check(
    "a for-sale parking page is not confirmed, however well it echoes the name",
    !forSaleVerdict.ok,
    forSaleVerdict.ok ? "" : forSaleVerdict.reason.slice(0, 70),
  );
  check(
    "a page sold through a domain broker is not confirmed",
    !verifyDomainOwnership("Acme", `<title>Acme.com is for sale | HugeDomains</title>`).ok,
  );

  const other = `<html><head><title>Zeptolab — makers of Cut the Rope</title></head><body>© ZeptoLab UK</body></html>`;
  check(
    "a different company with a similar name does not confirm the domain",
    !verifyDomainOwnership("Zepto Marketplace Private Limited", other).ok,
  );

  check(
    "the name is matched regardless of punctuation and case",
    verifyDomainOwnership("Hevo Data", `<title>HEVO DATA | Pipelines</title>`).ok,
  );

  check(
    "a page that never names itself is not confirmed",
    !verifyDomainOwnership("Acme", `<html><body><h1>Welcome</h1></body></html>`).ok,
  );

  const domains = candidateDomains("Hevo Data Inc");
  check(
    "candidate domains try .com first and include the Indian suffixes",
    domains[0] === "hevodata.com" && domains.some((d) => d.endsWith(".in")),
    domains.slice(0, 3).join(", "),
  );
  check(
    "a company suffix is stripped to produce a second stem",
    candidateDomains("Juspay Technologies").includes("juspay.com"),
  );
}

/* ------------------------------------------------------------------ *
 * 2. robots.txt and sitemap discovery
 * ------------------------------------------------------------------ */

async function robotsAndSitemaps() {
  section("robots.txt is read for instructions, never for permission");

  const robots = parseRobots(
    [
      "# comment",
      "Sitemap: https://x.com/sitemap.xml",
      "Sitemap: https://x.com/job-sitemap.xml",
      "User-agent: *",
      "Disallow: /admin",
      "Disallow: /internal",
      "",
      "User-agent: BadBot",
      "Disallow: /",
    ].join("\n"),
  );
  check("sitemap lines are collected", robots.sitemaps.length === 2);
  check(
    "only the rules addressed to everyone are applied",
    robots.disallowed.length === 2 && !robots.disallowed.includes("/"),
    robots.disallowed.join(", "),
  );
  check(
    "a blanket Disallow aimed at another agent does not block us",
    !robots.blocksCareers,
  );

  check(
    "a Disallow covering the careers path does block us",
    parseRobots("User-agent: *\nDisallow: /careers").blocksCareers,
  );
  check(
    "a site-wide Disallow blocks us",
    parseRobots("User-agent: *\nDisallow: /").blocksCareers,
  );
  check(
    "an empty robots.txt blocks nothing",
    !parseRobots("").blocksCareers,
  );

  check(
    "sitemaps named for jobs are picked out of the full list",
    jobSitemapsFrom([
      "https://x.com/sitemap.xml",
      "https://x.com/job-sitemap.xml",
      "https://x.com/careers-sitemap.xml",
    ]).length === 2,
  );

  /* A sitemap index whose job child carries the postings. */
  const pages: Record<string, string> = {
    "https://sitemapco.com/": page("<p>SitemapCo builds things.</p>", "SitemapCo"),
    "https://sitemapco.com/robots.txt":
      "User-agent: *\nSitemap: https://sitemapco.com/sitemap_index.xml\n",
    "https://sitemapco.com/sitemap_index.xml": `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://sitemapco.com/page-sitemap.xml</loc></sitemap>
      <sitemap><loc>https://sitemapco.com/job-sitemap.xml</loc></sitemap></sitemapindex>`,
    "https://sitemapco.com/job-sitemap.xml": `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://sitemapco.com/jobs/platform-engineer</loc><lastmod>2026-12-02</lastmod></url>
      <url><loc>https://sitemapco.com/jobs/ml-intern</loc></url></urlset>`,
  };

  // The sitemap route has to prove itself by producing a real posting.
  pages["https://sitemapco.com/jobs/platform-engineer"] = page(
    `<script type="application/ld+json">${JOB_LD("Platform Engineer", "https://sitemapco.com/jobs/platform-engineer", "Bengaluru")}</script>`,
  );

  const found = await discoverCompanyCareers("SitemapCo", client(pages), {
    domains: ["sitemapco.com"],
  });
  check(
    "a sitemap index is followed to the child named for jobs",
    found.finding?.kind === "sitemap" && found.finding.count === 2,
    found.finding ? `${found.finding.kind}, ${found.finding.count}` : "nothing found",
  );
  check(
    "the full-site sitemap is not crawled for job pages",
    !found.attempts.some((a) => a.url.includes("page-sitemap")),
  );

  /*
   * The PhonePe case. Their sitemap carries six URLs under /careers/ —
   * "life at phonepe", "diversity and inclusion", "learning and growth",
   * a privacy notice and the listing index — and not one vacancy. The
   * first version of this code approved it.
   */
  check(
    "careers section pages are not mistaken for vacancies",
    !looksLikeOnePosting("https://x.com/careers/life-at-phonepe/") &&
      !looksLikeOnePosting("https://x.com/careers/diversity-and-inclusion/") &&
      !looksLikeOnePosting("https://x.com/careers/job-openings/") &&
      !looksLikeOnePosting("https://x.com/careers/privacy-notice-california/"),
  );
  check(
    "an individual posting URL still counts",
    looksLikeOnePosting("https://x.com/careers/senior-backend-engineer-bengaluru") &&
      looksLikeOnePosting("https://x.com/jobs/4821-data-scientist"),
  );

  const marketingSitemap = {
    "https://marketing.test/": page("<p>Marketing Co.</p>", "Marketing Co"),
    "https://marketing.test/robots.txt": "User-agent: *\nSitemap: https://marketing.test/sitemap.xml\n",
    "https://marketing.test/sitemap.xml": `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://marketing.test/careers/life-at-marketing/</loc></url>
      <url><loc>https://marketing.test/careers/our-culture-and-values/</loc></url></urlset>`,
    "https://marketing.test/careers/our-culture-and-values/": page("<p>Our values.</p>", "Culture — Marketing Co"),
  };
  const notAJobsSitemap = await discoverCompanyCareers("Marketing Co", client(marketingSitemap), {
    domains: ["marketing.test"],
  });
  check(
    "a sitemap of careers marketing pages is not approved as a jobs index",
    notAJobsSitemap.finding?.kind !== "sitemap",
    notAJobsSitemap.finding?.kind ?? "nothing found",
  );

  const unprovenSitemap = {
    "https://unproven.test/": page("<p>Unproven.</p>", "Unproven"),
    "https://unproven.test/robots.txt": "User-agent: *\nSitemap: https://unproven.test/job-sitemap.xml\n",
    "https://unproven.test/job-sitemap.xml": `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://unproven.test/jobs/senior-engineer</loc></url></urlset>`,
    // The posting page exists but publishes nothing structured.
    "https://unproven.test/jobs/senior-engineer": page("<p>Senior Engineer. Apply by email.</p>", "Senior Engineer"),
  };
  const unproven = await discoverCompanyCareers("Unproven", client(unprovenSitemap), {
    domains: ["unproven.test"],
  });
  check(
    "a job-shaped URL that carries no JobPosting data does not prove a jobs sitemap",
    unproven.finding?.kind !== "sitemap",
    unproven.attempts.find((a) => a.url.includes("job-sitemap"))?.outcome.slice(0, 70) ?? "",
  );
}

/* ------------------------------------------------------------------ *
 * 3. Careers-page discovery and extraction
 * ------------------------------------------------------------------ */

async function discovery() {
  section("Finding the careers page, and reading what it publishes");

  const log: string[] = [];
  const found = await discoverCompanyCareers("Pallavi Labs", client(structuredSite(), log), {
    domains: ["pallavilabs.com"],
  });

  check("the domain is confirmed before anything else is fetched", found.domain === "pallavilabs.com");
  check(
    "the root page is fetched before the careers page",
    log.indexOf("https://pallavilabs.com/") < log.indexOf("https://pallavilabs.com/careers"),
  );
  check(
    "robots.txt is read before the careers paths are tried",
    log.indexOf("https://pallavilabs.com/robots.txt") <
      log.indexOf("https://pallavilabs.com/careers"),
  );
  check(
    "JSON-LD JobPostings are found on the careers page",
    found.finding?.kind === "json-ld" && found.finding.count === 2,
    found.finding?.detail,
  );
  check(
    "finding structured data stops the search immediately",
    !log.some((u) => u.includes("/work-with-us")),
    `${log.length} request(s)`,
  );

  const unconfirmed = await discoverCompanyCareers("Pallavi Labs", client({
    "https://elsewhere.com/": page("<p>A different company.</p>", "Elsewhere Inc"),
  }), { domains: ["elsewhere.com"] });
  check(
    "an unconfirmed domain ends the discovery with no careers fetch",
    unconfirmed.domain === null && unconfirmed.careersUrl === null,
  );
  check(
    "the attempts are recorded so a miss is auditable",
    unconfirmed.attempts.length === 1 && unconfirmed.attempts[0]!.outcome.startsWith("not confirmed"),
  );

  const blocked = await discoverCompanyCareers("Pallavi Labs", client({
    "https://pallavilabs.com/": page("<p>We are Pallavi Labs.</p>", "Pallavi Labs"),
    "https://pallavilabs.com/robots.txt": "User-agent: *\nDisallow: /careers\n",
    "https://pallavilabs.com/careers": page("<p>Jobs</p>"),
  }), { domains: ["pallavilabs.com"] });
  check(
    "a robots.txt that disallows the careers paths stops the crawl",
    blocked.careersUrl === null && blocked.robots?.blocksCareers === true,
  );

  /* The common real case: a React shell. */
  const shell = inspectCareersPage(
    "https://spa.example/careers",
    `<html><head><title>Careers</title></head><body><div id="__next"></div><script src="/app.js"></script></body></html>`,
  );
  check(
    "a client-rendered careers page is reported as JS_RENDER_REQUIRED",
    shell.kind === "js-rendered" && shell.count === 0,
    shell.detail.slice(0, 60),
  );
  check(
    "a client-rendered page is never treated as machine-readable",
    !isMachineReadable(shell.kind),
  );

  const links = inspectCareersPage(
    "https://listing.example/careers",
    page(
      `<a href="/careers/senior-backend-engineer">Senior Backend Engineer</a>
       <a href="/careers/search">All roles</a>
       <a href="https://jobs.lever.co/other/abc">Partner role</a>
       <a href="/blog/life-at-work">Blog</a>`,
    ),
  );
  check(
    "job-shaped links on the employer's own host are counted",
    links.kind === "links" && links.count === 1,
    `${links.count} link(s)`,
  );
  check(
    "a link list is not machine-readable publication",
    !isMachineReadable(links.kind),
  );
  check(
    "search, blog and off-host links are excluded",
    jobLinksIn(
      `<a href="/jobs/page/2">Next</a><a href="/jobs/staff-engineer">Staff Engineer</a>`,
      "https://listing.example/careers",
    ).length === 1,
  );

  /*
   * Microdata, which is what several of the largest Indian IT
   * employers' career platforms emit instead of JSON-LD.
   */
  const microdata = inspectCareersPage(
    "https://micro.test/job/developer/1333636355/",
    `<html><head><title>Developer Job Details</title></head><body>
       <div class="shell" itemscope itemtype="http://schema.org/JobPosting">
         <h1 itemprop="title">Senior Developer</h1>
         <meta itemprop="datePosted" content="2026-12-10">
         <div itemprop="description"><p>Build and ship services.</p></div>
         <span itemprop="jobLocation">Bengaluru, India</span>
       </div></body></html>`,
  );
  check(
    "a Microdata JobPosting is read as published structured data",
    microdata.kind === "json-ld" && microdata.count === 1,
    microdata.detail.slice(0, 60),
  );

  const viaMicrodata = extractMicrodata(
    `<div itemscope itemtype="https://schema.org/JobPosting">
       <span itemprop="title">Data Engineer</span>
       <span itemprop="jobLocation">Pune, India</span>
       <meta itemprop="datePosted" content="2026-11-30">
       <meta itemprop="validThrough" content="2027-01-15">
       <a itemprop="url" href="https://micro.test/job/data-engineer/9/">Apply</a>
       <div itemprop="description">Pipelines.</div>
     </div>`,
    "https://micro.test/careers",
  );
  const one = viaMicrodata.opportunities[0];
  check(
    "its title, location, dates and apply link are all carried",
    one?.title === "Data Engineer" &&
      one.location === "Pune, India" &&
      one.postedAt?.startsWith("2026-11-30") === true &&
      one.deadline?.startsWith("2027-01-15") === true &&
      one.applicationUrl === "https://micro.test/job/data-engineer/9/",
    JSON.stringify({ t: one?.title, l: one?.location, d: one?.deadline }),
  );
  check(
    "a Microdata item of an unsupported type is ignored",
    extractMicrodata(
      `<div itemscope itemtype="https://schema.org/Product"><span itemprop="name">A thing</span></div>`,
      "https://micro.test/",
    ).status !== "OK",
  );
  check(
    "a page with no Microdata at all is reported empty, not malformed",
    extractMicrodata("<p>Nothing here.</p>", "https://micro.test/").status === "EMPTY",
  );

  check(
    "declared RSS and Atom links are picked up and absolutised",
    declaredFeeds(
      `<link rel="alternate" type="application/atom+xml" href="/jobs.atom">`,
      "https://feed.example/careers",
    )[0] === "https://feed.example/jobs.atom",
  );

  check(
    "the careers paths are tried most-conventional first",
    CAREERS_PATHS[0] === "/careers" && CAREERS_PATHS[1] === "/jobs",
  );

  /*
   * A listing page whose postings carry JSON-LD one click away. The
   * links alone are an inference; following one makes it an observation.
   */
  const pageLinkSite = {
    "https://pagelinks.test/": page("<p>PageLinks.</p>", "PageLinks"),
    "https://pagelinks.test/careers": page(
      `<a href="/careers/senior-backend-engineer">Senior Backend Engineer</a>
       <a href="/careers/data-analyst-pune">Data Analyst</a>`,
      "Careers — PageLinks",
    ),
    "https://pagelinks.test/careers/senior-backend-engineer": page(
      `<script type="application/ld+json">${JOB_LD("Senior Backend Engineer", "https://pagelinks.test/careers/senior-backend-engineer", "Bengaluru")}</script>`,
    ),
    "https://pagelinks.test/careers/data-analyst-pune": page(
      `<script type="application/ld+json">${JOB_LD("Data Analyst", "https://pagelinks.test/careers/data-analyst-pune", "Pune")}</script>`,
    ),
  };
  const pageLinks = await discoverCompanyCareers("PageLinks", client(pageLinkSite), {
    domains: ["pagelinks.test"],
  });
  check(
    "links whose posting pages carry JobPosting data are upgraded to page-links",
    pageLinks.finding?.kind === "page-links",
    pageLinks.finding?.detail.slice(0, 70) ?? "nothing found",
  );
  check(
    "and page-links counts as publication for machines",
    isMachineReadable("page-links"),
  );

  const unverifiedLinks = await discoverCompanyCareers("PlainLinks", client({
    "https://plainlinks.test/": page("<p>PlainLinks.</p>", "PlainLinks"),
    "https://plainlinks.test/careers": page(
      `<a href="/careers/senior-backend-engineer">Senior Backend Engineer</a>`,
      "Careers — PlainLinks",
    ),
    "https://plainlinks.test/careers/senior-backend-engineer": page(
      "<p>Email us your CV.</p>",
      "Senior Backend Engineer — PlainLinks",
    ),
  }), { domains: ["plainlinks.test"] });
  check(
    "links whose posting pages publish nothing structured stay an inference",
    unverifiedLinks.finding?.kind === "links",
    unverifiedLinks.finding?.kind ?? "nothing found",
  );
  check(
    "and are therefore not approved",
    "refused" in approveFromDiscovery(unverifiedLinks),
  );

  /*
   * A careers page whose only machine-readable thing is the company
   * blog's RSS feed. This is the common WordPress shape, and it was
   * approving employers: the declared feed was graded `feed`, `feed`
   * counts as publication for machines, and the approval went through on
   * the strength of marketing posts. The feed is now graded for what was
   * proven about it, so verification failing leaves it unapprovable.
   */
  const blogFeed = await discoverCompanyCareers("Bloggy Labs", client({
    "https://bloggy.test/": page("<p>Bloggy Labs.</p>", "Bloggy Labs"),
    "https://bloggy.test/careers": page(
      `<p>We are always hiring. Write to careers@bloggy.test.</p>
       <link rel="alternate" type="application/rss+xml" href="https://bloggy.test/feed/" />`,
      "Careers — Bloggy Labs",
    ),
    "https://bloggy.test/feed/": `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <title>Bloggy Labs Blog</title>
        <item><title>Series B announced</title><link>https://bloggy.test/blog/series-b</link></item>
        <item><title>Our 2026 roadmap</title><link>https://bloggy.test/blog/roadmap-2026</link></item>
      </channel></rss>`,
  }), { domains: ["bloggy.test"] });

  check(
    "a declared feed whose entries are not postings is graded as declared only",
    blogFeed.finding?.kind === "feed-declared",
    `${blogFeed.finding?.kind ?? "nothing found"} — ${blogFeed.finding?.detail ?? ""}`,
  );
  check(
    "an unverified declared feed is not publication for machines",
    !isMachineReadable("feed-declared"),
  );
  check(
    "so a company whose only feed is its blog is refused, not approved",
    "refused" in approveFromDiscovery(blogFeed),
    JSON.stringify(approveFromDiscovery(blogFeed)),
  );
  check(
    "a verified jobs feed is still publication for machines",
    isMachineReadable("feed"),
  );

  /* A careers page that is a brochure plus a button to an ATS. */
  const hints = atsLinksIn(
    `<a href="https://boards.greenhouse.io/acmecorp">See openings</a>
     <a href="https://jobs.lever.co/acme-labs/abc-123">A role</a>
     <a href="https://www.linkedin.com/company/acme">LinkedIn</a>`,
  );
  check(
    "a link out to an ATS is recognised as a lead for the existing prober",
    hints.length === 2 &&
      hints.some((h) => h.sourceId === "greenhouse" && h.boardId === "acmecorp") &&
      hints.some((h) => h.sourceId === "lever" && h.boardId === "acme-labs"),
    hints.map((h) => `${h.sourceId}/${h.boardId}`).join(", "),
  );

  const brochure = await discoverCompanyCareers("Brochure Co", client({
    "https://brochure.test/": page("<p>Brochure Co.</p>", "Brochure Co"),
    "https://brochure.test/careers": page(
      `<p>We are hiring.</p><a href="https://boards.greenhouse.io/brochureco">View our openings</a>`,
      "Careers — Brochure Co",
    ),
  }), { domains: ["brochure.test"] });
  check(
    "the ATS token is reported rather than the page being written off",
    brochure.atsHints.some((h) => h.boardId === "brochureco"),
    JSON.stringify(brochure.atsHints),
  );
  check(
    "but an ATS link is never itself an approval of the careers site",
    "refused" in approveFromDiscovery(brochure),
  );
}

/* ------------------------------------------------------------------ *
 * 4. Approval — what counts as permission
 * ------------------------------------------------------------------ */

async function approvals() {
  section("Permission is publication for machines, not an open door");

  resetRuntimeApprovals();

  const structured = await discoverCompanyCareers("Pallavi Labs", client(structuredSite()), {
    domains: ["pallavilabs.com"],
  });
  const approved = approveFromDiscovery(structured);
  check(
    "a site publishing JobPosting JSON-LD is approved",
    "sourceId" in approved && approved.sourceId === "careers:pallavi-labs",
    "sourceId" in approved ? approved.sourceId : approved.refused,
  );

  const policy = employerPolicyFor("careers:pallavi-labs");
  check("the approval creates an APPROVED policy", policy?.status === "APPROVED");
  check(
    "the policy records what was actually observed",
    Boolean(policy?.evidence?.includes("Domain confirmed")) &&
      Boolean(policy?.evidence?.includes("Published for machines")),
  );
  check(
    "employer sites are crawled far more slowly than an ATS API",
    (policy?.minRequestIntervalMs ?? 0) >= 3000,
    `${policy?.minRequestIntervalMs}ms`,
  );

  /* The refusals. */
  const linksOnly = await discoverCompanyCareers("Linky", client({
    "https://linky.com/": page("<p>Linky.</p>", "Linky"),
    "https://linky.com/careers": page(`<a href="/careers/engineer">Engineer</a>`, "Careers — Linky"),
  }), { domains: ["linky.com"] });
  const refusedLinks = approveFromDiscovery(linksOnly);
  check(
    "a page we could only read by inferring from its markup is not approved",
    "refused" in refusedLinks,
    "refused" in refusedLinks ? refusedLinks.refused.slice(0, 70) : "",
  );

  const spa = await discoverCompanyCareers("Shelly", client({
    "https://shelly.com/": page("<p>Shelly.</p>", "Shelly"),
    "https://shelly.com/careers": `<html><head><title>Careers</title></head><body><div id="root"></div><script src="/a.js"></script></body></html>`,
  }), { domains: ["shelly.com"] });
  check(
    "a client-rendered careers page is not approved",
    "refused" in approveFromDiscovery(spa),
  );

  check(
    "an approval with no evidence is refused outright",
    throws(() =>
      approveEmployer({
        slug: "x",
        companyName: "X",
        domains: ["x.com"],
        careersUrl: "https://x.com/careers",
        jobDataKind: "json-ld",
        evidence: "   ",
        reviewedOn: "2026-12-17",
      }),
    ),
  );
  check(
    "an approval whose start URL is on another host is refused",
    throws(() =>
      approveEmployer({
        slug: "y",
        companyName: "Y",
        domains: ["y.com"],
        careersUrl: "https://attacker.example/careers",
        jobDataKind: "json-ld",
        evidence: "observed",
        reviewedOn: "2026-12-17",
      }),
    ),
  );

  /* Authorization actually bites. */
  check(
    "an unapproved employer cannot be fetched at all",
    throws(() => authorize("careers:nobody", "https://nobody.com/careers", "public-html")) ,
  );
  check(
    "an approved employer cannot be used to fetch a different domain",
    throws(() =>
      authorize("careers:pallavi-labs", "https://evil.example/careers", "public-html"),
    ),
  );
  check(
    "an approved employer's own careers page is authorized",
    !throws(() =>
      authorize("careers:pallavi-labs", "https://pallavilabs.com/careers", "public-html"),
    ),
  );
  check(
    "a subdomain of the approved host is inside the policy, by the dot-boundary rule",
    !throws(() =>
      authorize("careers:pallavi-labs", "https://careers.pallavilabs.com/x", "public-html"),
    ),
  );
  check(
    "a lookalike host is rejected on the dot boundary",
    throws(() =>
      authorize("careers:pallavi-labs", "https://evilpallavilabs.com/careers", "public-html"),
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 5. Leads: one model, one promotion guard
 * ------------------------------------------------------------------ */

async function leads() {
  section("Careers discoveries are ordinary leads under the same guard");

  resetRuntimeApprovals();
  const structured = await discoverCompanyCareers("Pallavi Labs", client(structuredSite()), {
    domains: ["pallavilabs.com"],
  });

  const beforeApproval = careersLeadFrom(structured)!;
  check(
    "before approval the lead records that no policy exists",
    beforeApproval.evidence.authorization === "NO_POLICY",
  );
  check(
    "and it is therefore held, not promoted",
    evaluateLead(beforeApproval).action === "pending",
    evaluateLead(beforeApproval).why.slice(0, 70),
  );

  approveFromDiscovery(structured);
  const lead = careersLeadFrom(structured)!;
  check("the lead uses the existing lead model", lead.detectedAts === "careers");
  check("its board identifier is the employer slug", lead.detectedBoardId === "pallavi-labs");
  check("its careers URL is the page a reviewer would open", lead.careersUrl === "https://pallavilabs.com/careers");
  check("a confirmed domain grades the match exact", lead.evidence.grade === "exact");
  check(
    "the domain and published form travel with the lead",
    lead.evidence.careersDomain === "pallavilabs.com" && lead.evidence.careersKind === "json-ld",
  );
  check("an approved lead may be promoted", evaluateLead(lead).action === "promote");

  const unreadable = careersLeadFrom({
    ...structured,
    finding: { url: "https://pallavilabs.com/careers", kind: "js-rendered", count: 0, followUps: [], detail: "shell" },
  })!;
  check(
    "a lead with no readable postings is never promoted",
    evaluateLead(unreadable).action !== "promote",
    evaluateLead(unreadable).why.slice(0, 60),
  );

  check(
    "the stored-JSON guard reaches the same verdict for a careers lead",
    promotionGuard({
      name: lead.name,
      detectedAts: lead.detectedAts,
      detectedBoardId: lead.detectedBoardId,
      evidence: JSON.parse(JSON.stringify(lead.evidence)),
    }).action === "promote",
  );
  check(
    "a careers lead with no evidence at all is held",
    promotionGuard({
      name: "Mystery",
      detectedAts: "careers",
      detectedBoardId: "mystery",
      evidence: null,
    }).action === "pending",
  );

  check("the slug is stable across rediscovery", employerSlug("Pallavi Labs") === employerSlug("pallavi labs"));
}

/* ------------------------------------------------------------------ *
 * 6. Restart recovery of approvals
 * ------------------------------------------------------------------ */

async function restartRecovery() {
  section("A restarted worker restores approvals or fetches nothing");

  resetRuntimeApprovals();
  const store = new MemoryIngestionStore();
  const structured = await discoverCompanyCareers("Pallavi Labs", client(structuredSite()), {
    domains: ["pallavilabs.com"],
  });
  approveFromDiscovery(structured);
  const lead = careersLeadFrom(structured)!;

  const recorded = await store.recordDiscoveredCompany(lead);
  const board = await store.promoteDiscoveredCompany(recorded.id);
  check("the lead promotes to a board on the careers source", board?.sourceId === "careers");
  check("the board is keyed by the employer slug", board?.boardIdentifier === "pallavi-labs");

  /* The restart. */
  resetRuntimeApprovals();
  check(
    "after a restart the approval is gone",
    employerApproval("careers:pallavi-labs") === undefined,
  );
  check(
    "and the employer's own page is denied",
    throws(() => authorize("careers:pallavi-labs", "https://pallavilabs.com/careers", "public-html")),
  );

  const restored = await loadEmployerApprovals(store);
  check("the approval is rebuilt from the lead that justified it", restored.loaded.includes("pallavi-labs"));
  check("nothing is left unrestored", restored.unrestored.length === 0, JSON.stringify(restored.unrestored));
  check(
    "the restored approval carries the original start URL and form",
    employerApproval("careers:pallavi-labs")?.careersUrl === "https://pallavilabs.com/careers" &&
      employerApproval("careers:pallavi-labs")?.jobDataKind === "json-ld",
  );
  check(
    "restoring twice does not double-register the employer",
    (await loadEmployerApprovals(store)) &&
      approvedEmployers().filter((e) => e === "careers:pallavi-labs").length === 1,
  );

  /* A lead that predates careers grading must not be trusted. */
  resetRuntimeApprovals();
  const stale = new MemoryIngestionStore();
  const staleLead = await stale.recordDiscoveredCompany({
    name: "Old Co",
    careersUrl: "https://oldco.com/careers",
    detectedAts: "careers",
    detectedBoardId: "old-co",
    confidence: 0.9,
    discoveredVia: "manual",
    evidence: { grade: "exact", authorization: "APPROVED", jobCount: 3 },
  });
  await stale.promoteDiscoveredCompany(staleLead.id, { approvedBy: "operator" });
  const partial = await loadEmployerApprovals(stale);
  check(
    "a board whose lead lost its facts is left unapproved, not approved on trust",
    partial.loaded.length === 0 && partial.unrestored.length === 1,
    partial.unrestored[0]?.reason.slice(0, 60),
  );
}

/* ------------------------------------------------------------------ *
 * 7. The connector: completeness and refusal to look empty
 * ------------------------------------------------------------------ */

async function connector() {
  section("An unreadable crawl fails loudly rather than reporting zero jobs");

  resetRuntimeApprovals();
  const structured = await discoverCompanyCareers("Pallavi Labs", client(structuredSite()), {
    domains: ["pallavilabs.com"],
  });
  approveFromDiscovery(structured);

  const result = await withFetch(structuredSite(), () =>
    careersConnector.fetchJobs({
      board: { boardIdentifier: "pallavi-labs", companyName: "Pallavi Labs" },
      http: client({}),
      logger: silent,
      limit: 50,
    }),
  );
  check("the approved careers page yields its postings", result.jobs.length === 2, `${result.jobs.length} job(s)`);

  const job = result.jobs.find((j) => j.title === "Backend Engineer")!;
  check("the title is preserved verbatim", job.title === "Backend Engineer");
  check("the employer is carried", job.companyName === "Pallavi Labs");
  check("the original listing URL is kept", job.externalUrl === "https://pallavilabs.com/careers/backend-engineer");
  check("the application URL is the publisher's own", job.applicationUrl === "https://pallavilabs.com/careers/backend-engineer");
  check("the location is carried", (job.location ?? "").includes("Bengaluru"));
  check("the country is carried", job.country === "India");
  check("the posted date is carried", job.postedAt?.startsWith("2026-12-01") === true);
  check(
    "provenance and extraction confidence are recorded",
    (job.raw as { discoveredVia?: string }).discoveredVia === "careers-site" &&
      typeof (job.raw as { extractionConfidence?: number }).extractionConfidence === "number",
  );
  check(
    "no deadline is invented when the publisher states none",
    job.deadline === undefined,
  );

  /* The external id must be stable. */
  check(
    "a tracking parameter does not create a second copy of a job",
    canonicalUrl("https://x.com/jobs/a?utm_source=x#top") === canonicalUrl("https://x.com/jobs/a/"),
  );

  /* An unapproved board cannot fetch. */
  resetRuntimeApprovals();
  check(
    "a board whose approval is missing throws rather than returning nothing",
    await withFetch(structuredSite(), () =>
      rejects(() =>
        careersConnector.fetchJobs({
          board: { boardIdentifier: "pallavi-labs", companyName: "Pallavi Labs" },
          http: client({}),
          logger: silent,
          limit: 50,
        }),
      ),
    ),
  );
  check(
    "and such a board fails validation before it is ever registered",
    !careersConnector.validateBoard("pallavi-labs").ok,
  );

  /* A client-rendered page must not read as an empty board. */
  resetRuntimeApprovals();
  approveEmployer({
    slug: "shelly",
    companyName: "Shelly",
    domains: ["shelly.test"],
    careersUrl: "https://shelly.test/careers",
    jobDataKind: "json-ld",
    evidence: "fixture",
    reviewedOn: "2026-12-17",
  });
  check(
    "a careers page that lost its structured data throws instead of emptying the board",
    await withFetch(
      {
        "https://shelly.test/careers": `<html><head><title>Careers</title></head><body><div id="root"></div><script src="/a.js"></script></body></html>`,
      },
      () =>
        rejects(() =>
          careersConnector.fetchJobs({
            board: { boardIdentifier: "shelly", companyName: "Shelly" },
            http: client({}),
            logger: silent,
            limit: 50,
          }),
        ),
    ),
  );

  /* Sitemap route, with a failure rate above the tolerance. */
  resetRuntimeApprovals();
  approveEmployer({
    slug: "flaky",
    companyName: "Flaky",
    domains: ["flaky.test"],
    careersUrl: "https://flaky.test/job-sitemap.xml",
    jobDataKind: "sitemap",
    evidence: "fixture",
    reviewedOn: "2026-12-17",
  });

  const flakyPages: Record<string, string> = {
    "https://flaky.test/job-sitemap.xml": `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      ${["alpha-engineer", "beta-engineer", "gamma-engineer", "delta-engineer", "epsilon-engineer"].map((s) => `<url><loc>https://flaky.test/jobs/${s}</loc></url>`).join("")}
      </urlset>`,
    "https://flaky.test/jobs/alpha-engineer": page(
      `<script type="application/ld+json">${JOB_LD("Engineer A", "https://flaky.test/jobs/alpha-engineer", "Bengaluru")}</script>`,
    ),
  };
  // beta..epsilon are absent, so four of five posting pages fail.
  check(
    "a crawl that lost most of its posting pages refuses to report a partial catalogue",
    await withFetch(flakyPages, () =>
      rejects(() =>
        careersConnector.fetchJobs({
          board: { boardIdentifier: "flaky", companyName: "Flaky" },
          http: client({}),
          logger: silent,
          limit: 50,
        }),
      ),
    ),
  );

  /* The same sitemap, complete: the run must succeed and carry all five. */
  const wholePages = { ...flakyPages };
  for (const s of ["beta-engineer", "gamma-engineer", "delta-engineer", "epsilon-engineer"]) {
    wholePages[`https://flaky.test/jobs/${s}`] = page(
      `<script type="application/ld+json">${JOB_LD(`Engineer ${s.toUpperCase()}`, `https://flaky.test/jobs/${s}`, "Bengaluru")}</script>`,
    );
  }
  const whole = await withFetch(wholePages, () =>
    careersConnector.fetchJobs({
      board: { boardIdentifier: "flaky", companyName: "Flaky" },
      http: client({}),
      logger: silent,
      limit: 50,
    }),
  );
  check(
    "a jobs sitemap is followed to every posting page it lists",
    whole.jobs.length === 5,
    `${whole.jobs.length} job(s)`,
  );
  check(
    "each posting keeps its own URL as its identifier",
    new Set(whole.jobs.map((j) => j.externalId)).size === 5,
  );
  check(
    "a posting page naming another employer is attributed to the approved company and flagged",
    whole.jobs.every((j) => j.companyName === "Flaky") &&
      whole.warnings.some((w) => w.includes("names its employer as")),
    `${whole.warnings.length} warning(s)`,
  );

  /* The page-links route, end to end through the connector. */
  const pageLinkSite = {
    "https://pagelinks.test/careers": page(
      `<a href="/careers/senior-backend-engineer">Senior Backend Engineer</a>
       <a href="/careers/data-analyst-pune">Data Analyst</a>
       <a href="/careers/life-at-pagelinks">Life here</a>`,
      "Careers — PageLinks",
    ),
    "https://pagelinks.test/careers/senior-backend-engineer": page(
      `<script type="application/ld+json">${JOB_LD("Senior Backend Engineer", "https://pagelinks.test/careers/senior-backend-engineer", "Bengaluru")}</script>`,
    ),
    "https://pagelinks.test/careers/data-analyst-pune": page(
      `<script type="application/ld+json">${JOB_LD("Data Analyst", "https://pagelinks.test/careers/data-analyst-pune", "Pune")}</script>`,
    ),
  };
  approveEmployer({
    slug: "pagelinks",
    companyName: "PageLinks",
    domains: ["pagelinks.test"],
    careersUrl: "https://pagelinks.test/careers",
    jobDataKind: "page-links",
    evidence: "fixture",
    reviewedOn: "2026-12-17",
  });
  const viaLinks = await withFetch(pageLinkSite, () =>
    careersConnector.fetchJobs({
      board: { boardIdentifier: "pagelinks", companyName: "PageLinks" },
      http: client({}),
      logger: silent,
      limit: 50,
    }),
  );
  check(
    "the page-links route reads each linked posting's JSON-LD",
    viaLinks.jobs.length === 2,
    `${viaLinks.jobs.length} job(s)`,
  );
  check(
    "a 'life at' page linked beside the postings is not ingested as a job",
    !viaLinks.jobs.some((j) => j.externalUrl.includes("life-at")),
  );

  /* The per-run cap must read as a cap, not as a shrunken catalogue. */
  const capped = await withFetch(wholePages, () =>
    careersConnector.fetchJobs({
      board: { boardIdentifier: "flaky", companyName: "Flaky" },
      http: client({}),
      logger: silent,
      limit: 2,
    }),
  );
  check(
    "a run capped mid-catalogue says so, so the rest is not treated as closed",
    capped.jobs.length === 2 &&
      capped.warnings.some((w) => w.includes("not treated as closed")),
    `${capped.jobs.length} job(s)`,
  );
}

/* ------------------------------------------------------------------ *
 * 8. One job, two discoveries
 * ------------------------------------------------------------------ */

async function duplicates() {
  section("The same job found twice is one listing");

  const { jobs } = normalizeBatch(
    [
      {
        externalId: "https://pallavilabs.com/careers/backend-engineer",
        externalUrl: "https://pallavilabs.com/careers/backend-engineer",
        applicationUrl: "https://pallavilabs.com/careers/backend-engineer",
        title: "Backend Engineer",
        companyName: "Pallavi Labs",
        location: "Bengaluru, India",
        country: "India",
        raw: {},
      },
      {
        externalId: "gh-99",
        externalUrl: "https://job-boards.greenhouse.io/pallavilabs/jobs/99",
        applicationUrl: "https://pallavilabs.com/careers/backend-engineer",
        title: "Backend Engineer",
        companyName: "Pallavi Labs",
        location: "Bengaluru, India",
        country: "India",
        raw: {},
      },
    ],
    { defaultType: "FULL_TIME" },
  );
  check("both shapes normalise", jobs.length === 2);

  const index = buildIndex([]);
  indexJob(index, jobs[0]!, "opp-1", { selfIdentifying: false });
  const match = findDuplicate(jobs[1]!, index, undefined, { selfIdentifying: false });
  check(
    "an ATS copy merges into the careers-site listing on the application URL",
    match?.opportunityId === "opp-1",
    match ? `${match.reason} @ ${match.confidence}` : "no match",
  );

  /*
   * The HCL Technologies defect, as found by the first real crawl: four
   * separate requisitions all titled "Hunter", collapsed into one
   * listing with four source rows. The publisher gave them four
   * different ids, which is the publisher saying they are four jobs.
   */
  const hunters = normalizeBatch(
    [1, 2, 3, 4].map((n) => ({
      externalId: `https://careers.example/job/Hunter/134167${n}55`,
      externalUrl: `https://careers.example/job/Hunter/134167${n}55`,
      applicationUrl: `https://careers.example/job/Hunter/134167${n}55`,
      title: "Hunter",
      companyName: "Example Technologies",
      raw: {},
    })),
    { defaultType: "FULL_TIME" },
  ).jobs;

  const hunterIndex = buildIndex([]);
  const assigned: string[] = [];
  for (const [i, h] of hunters.entries()) {
    const match = findDuplicate(h, hunterIndex, undefined, { sourceId: "careers" });
    const id = match?.opportunityId ?? `opp-hunter-${i}`;
    assigned.push(id);
    indexJob(hunterIndex, h, id, { sourceId: "careers" });
  }
  check(
    "four same-titled requisitions from one publisher stay four listings",
    new Set(assigned).size === 4,
    `${new Set(assigned).size} distinct listing(s)`,
  );

  /*
   * And the same titles from a *different* publisher still merge — the
   * rule must not cost the cross-source deduplication it protects.
   */
  const fromAts = normalizeBatch(
    [
      {
        externalId: "gh-hunter-1",
        externalUrl: "https://job-boards.greenhouse.io/exampletech/jobs/1",
        applicationUrl: "https://job-boards.greenhouse.io/exampletech/jobs/1",
        title: "Hunter",
        companyName: "Example Technologies",
        raw: {},
      },
    ],
    { defaultType: "FULL_TIME" },
  ).jobs[0]!;
  check(
    "but another publisher's copy of one of them still merges",
    findDuplicate(fromAts, hunterIndex, undefined, { sourceId: "greenhouse" }) !== null,
  );

  /* The second half of the same defect: titles truncated at " - ". */
  const trackManagers = normalizeBatch(
    [
      {
        externalId: "https://careers.example/job/Track-Manager-A/1",
        externalUrl: "https://careers.example/job/Track-Manager-A/1",
        applicationUrl: "https://careers.example/job/Track-Manager-A/1",
        title: "Track Manager - Active Directory Service Interfaces",
        companyName: "Example Technologies",
        raw: {},
      },
      {
        externalId: "https://careers.example/job/Track-Manager-B/2",
        externalUrl: "https://careers.example/job/Track-Manager-B/2",
        applicationUrl: "https://careers.example/job/Track-Manager-B/2",
        title: "Track Manager - JBoss Application Server, Apache Tomcat",
        companyName: "Example Technologies",
        raw: {},
      },
    ],
    { defaultType: "FULL_TIME" },
  ).jobs;

  const tmIndex = buildIndex([]);
  indexJob(tmIndex, trackManagers[0]!, "opp-tm-1", { sourceId: "careers" });
  check(
    "two roles that differ only after the dash are not merged into one",
    findDuplicate(trackManagers[1]!, tmIndex, undefined, { sourceId: "careers" }) === null,
  );

  const other = normalizeBatch(
    [
      {
        externalId: "https://pallavilabs.com/careers/data-analyst",
        externalUrl: "https://pallavilabs.com/careers/data-analyst",
        applicationUrl: "https://pallavilabs.com/careers/data-analyst",
        title: "Data Analyst",
        companyName: "Pallavi Labs",
        location: "Pune, India",
        country: "India",
        raw: {},
      },
    ],
    { defaultType: "FULL_TIME" },
  ).jobs[0]!;
  check(
    "a different role at the same company is not merged",
    findDuplicate(other, index, undefined, { selfIdentifying: false }) === null,
  );
}

/* ------------------------------------------------------------------ *
 * 9. India relevance
 * ------------------------------------------------------------------ */

async function indiaRelevance() {
  section("India is read from what the listing says, never inferred");

  const cases: {
    label: string;
    input: Parameters<typeof classifyIndiaRelevance>[0];
    expect: ReturnType<typeof classifyIndiaRelevance>["relevance"];
  }[] = [
    {
      label: "a Bengaluru office is India",
      input: { location: "Bengaluru, India", country: "India" },
      expect: "india",
    },
    {
      label: "an Indian city with no country field still resolves",
      input: { location: "Pune, Maharashtra" },
      expect: "india",
    },
    {
      label: "remote and explicitly open to India",
      input: { location: "Remote", workMode: "remote", description: "Open to candidates in India." },
      expect: "remote-india",
    },
    {
      label: "remote with nothing said about India is not India",
      input: { location: "Remote", workMode: "remote", description: "We are a distributed team." },
      expect: "global",
    },
    {
      label: "a US role listing India among eligible countries is reachable but not India",
      input: {
        location: "San Francisco, CA, USA",
        country: "United States",
        description: "Applicants from India, Brazil and Poland are eligible.",
      },
      expect: "global-india-eligible",
    },
    {
      label: "a US role at an Indian-founded company is not India",
      input: { location: "Pleasanton, California", country: "United States", description: "India's largest fintech." },
      expect: "global",
    },
    {
      label: "an unparsable location stays unknown",
      input: { location: "HQ" },
      expect: "unknown",
    },
    {
      label: "nothing stated at all stays unknown",
      input: {},
      expect: "unknown",
    },
    {
      label: "serving customers across India is about the market, not the job",
      input: { location: "Remote", workMode: "remote", description: "We serve customers across India." },
      expect: "global",
    },
    {
      label: "a stated IST requirement makes a remote role India-open",
      input: { location: "Remote", workMode: "remote", description: "You will work IST hours." },
      expect: "remote-india",
    },
    {
      label: "a listing that says the work is in India, with no city",
      input: { location: "", description: "This role is based in India." },
      expect: "india",
    },
  ];

  for (const c of cases) {
    const verdict = classifyIndiaRelevance(c.input);
    check(c.label, verdict.relevance === c.expect, `${verdict.relevance} — ${verdict.evidence.slice(0, 60)}`);
  }

  const tally = tallyRelevance(cases.map((c) => classifyIndiaRelevance(c.input)));
  check(
    "every bucket is counted and none is folded into another",
    Object.values(tally).reduce((a, b) => a + b, 0) === cases.length,
    JSON.stringify(tally),
  );
  check(
    "unknown is never counted as India",
    classifyIndiaRelevance({ location: "HQ", description: "India's largest." }).relevance === "unknown",
  );
}

/* ------------------------------------------------------------------ *
 * 10. End to end through the existing pipeline
 * ------------------------------------------------------------------ */

async function endToEnd() {
  section("Career-page listings travel the existing ingestion path");

  resetRuntimeApprovals();
  const structured = await discoverCompanyCareers("Pallavi Labs", client(structuredSite()), {
    domains: ["pallavilabs.com"],
  });
  approveFromDiscovery(structured);

  const store = new MemoryIngestionStore();
  const recorded = await store.recordDiscoveredCompany(careersLeadFrom(structured)!);
  await store.promoteDiscoveredCompany(recorded.id);

  await withFetch(structuredSite(), async () => {
  const first = await runSync({ sourceId: "careers", store });
  check("the run succeeds through runSync, not a parallel path", first.status === "SUCCESS", first.status);
  check("both postings are created", first.itemsCreated === 2, `${first.itemsCreated} created`);
  check("nothing is closed on the first run", first.itemsClosed === 0);

  const second = await runSync({ sourceId: "careers", store });
  check(
    "a second run is idempotent — nothing created, nothing closed",
    second.itemsCreated === 0 && second.itemsClosed === 0,
    `${second.itemsCreated} created, ${second.itemsUnchanged} unchanged, ${second.itemsClosed} closed`,
  );

  /* The approval is dropped, as after a restart. */
  resetRuntimeApprovals();
  const afterRestart = await runSync({ sourceId: "careers", store });
  check(
    "after a restart the run restores the approval and still finds the jobs",
    afterRestart.status === "SUCCESS" && afterRestart.itemsClosed === 0,
    `${afterRestart.status}, ${afterRestart.itemsClosed} closed`,
  );

  });

  /* The site goes dark. */
  const dark = await withFetch({}, () => runSync({ sourceId: "careers", store }));
  check(
    "a careers site that stops answering closes nothing",
    dark.itemsClosed === 0,
    `${dark.status}, ${dark.itemsClosed} closed`,
  );
  check(
    "and the failure is reported rather than hidden",
    dark.status !== "SUCCESS" || dark.warnings.length > 0,
    dark.status,
  );
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof AuthorizationError || error instanceof Error;
  }
}

async function rejects(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (error) {
    return error instanceof Error || error instanceof CrawlDeniedError;
  }
}

async function main() {
  console.log("Employer career-page discovery, extraction and India relevance\n");

  await domainValidation();
  await robotsAndSitemaps();
  await discovery();
  await approvals();
  await leads();
  await restartRecovery();
  await connector();
  await duplicates();
  await indiaRelevance();
  await endToEnd();

  resetRuntimeApprovals();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
