/**
 * The shared crawler: authorization, fetching, extraction, completeness.
 *
 *     npm run verify:crawler
 *
 * Every test runs against a scripted `fetch` and local fixtures. Nothing
 * here touches the network, so the suite is deterministic and cannot
 * spend anyone's rate limit or depend on a third party's uptime.
 *
 * The emphasis is on the refusals. Most of what a crawler must get right
 * is what it declines to do: fetch an unapproved host, follow a redirect
 * somewhere private, treat a 403 as an empty page, or let a half-finished
 * crawl retire live listings.
 */
import "dotenv/config";

import {
  authorize,
  checkAuthorization,
  describePolicy,
  hostMatches,
  policyFor,
  SOURCE_POLICIES,
} from "../src/server/crawler/authorization";
import {
  crawlFetch,
  fetchAs,
  MemoryConditionalStore,
  redact,
  resetDomainState,
  crawlBackoff,
} from "../src/server/crawler/fetcher";
import {
  extract,
  extractFeed,
  extractHtml,
  extractJsonLd,
  extractPdfText,
  extractSitemap,
  looksClientRendered,
} from "../src/server/crawler/extractors";
import { classify } from "../src/server/crawler/classify";
import { closureAuthority, CrawlTracker } from "../src/server/crawler/completeness";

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

const noSleep = async () => {};

/** A scripted fetch: a queue of responses, and a log of what was asked. */
function scriptedFetch(
  responses: (Response | (() => Response | Promise<Response>) | Error)[],
) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  let i = 0;
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === "string" ? url : url.toString();
    calls.push({
      url: u,
      headers: (init?.headers as Record<string, string>) ?? {},
    });
    const next = responses[Math.min(i, responses.length - 1)];
    i++;
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  }) as unknown as typeof fetch;
  return { impl, calls, get count() { return i; } };
}

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers: { "content-type": "text/html", ...headers } });

/* ------------------------------------------------------------------ *
 * Authorization
 * ------------------------------------------------------------------ */

function authorization() {
  section("Authorization: deny by default");
  check(
    "a source with no policy is refused",
    checkAuthorization("totally-unknown", "https://example.com/x", "public-api").ok === false,
  );
  check(
    "and the reason names the missing policy",
    (checkAuthorization("nope", "https://example.com", "public-api") as { reason: string }).reason ===
      "unknown-source",
  );

  section("Authorization: status is honoured");
  check(
    "an approved source is allowed on its own domain",
    checkAuthorization("greenhouse", "https://boards-api.greenhouse.io/v1/boards/acme/jobs", "public-api").ok,
  );
  /*
   * Freshersworld is the case that matters: a permissive robots.txt and
   * a Terms of Use that forbids ingestion. The gate must follow the
   * contract, not the crawl directive.
   */
  check(
    "a contractually blocked source is refused even though it is crawlable",
    checkAuthorization("freshersworld", "https://www.freshersworld.com/jobs/x", "public-html").ok === false,
  );
  check(
    "a pending source is refused until configured",
    checkAuthorization("serpapi", "https://serpapi.com/search", "public-api").ok === false,
  );
  check(
    "and pending is distinguishable from blocked",
    policyFor("serpapi")?.status === "AUTHORIZATION_PENDING" &&
      policyFor("freshersworld")?.status === "BLOCKED",
  );

  section("Authorization: domains");
  check(
    "a subdomain of an approved domain is allowed",
    hostMatches("careers.recruitee.com", "recruitee.com"),
  );
  /*
   * The lookalike test. A naive endsWith() would allow this, and an
   * attacker only needs one such host to turn the gate into decoration.
   */
  check(
    "a lookalike domain is not a subdomain",
    !hostMatches("evil-recruitee.com", "recruitee.com"),
  );
  check(
    "nor is a suffix collision",
    !hostMatches("notgreenhouse.io", "greenhouse.io"),
  );
  check(
    "an unapproved host is refused for an approved source",
    (checkAuthorization("greenhouse", "https://evil.example/jobs", "public-api") as { reason: string })
      .reason === "domain-not-approved",
  );

  section("Authorization: paths and methods");
  check(
    "FSSAI is allowed on its internship path",
    checkAuthorization("fssai", "https://sites.fssai.gov.in/internship/api/metadata", "public-api").ok,
  );
  /*
   * The path prefix is what keeps the crawler away from the
   * CAPTCHA-protected application flow at a different path.
   */
  check(
    "but not elsewhere on the same host",
    (checkAuthorization("fssai", "https://sites.fssai.gov.in/admin/users", "public-api") as { reason: string })
      .reason === "path-not-approved",
  );
  check(
    "a method the source is not approved for is refused",
    (checkAuthorization("greenhouse", "https://boards-api.greenhouse.io/x", "sitemap") as { reason: string })
      .reason === "method-not-approved",
  );

  section("Authorization: unsafe URLs never reach the network");
  for (const [label, url] of [
    ["localhost", "http://localhost:3000/x"],
    ["loopback by IP", "http://127.0.0.1/x"],
    ["a private range", "http://10.0.0.5/x"],
    ["link-local", "http://169.254.169.254/latest/meta-data/"],
    ["a file URL", "file:///etc/passwd"],
    ["embedded credentials", "https://user:pass@boards-api.greenhouse.io/x"],
  ] as [string, string][]) {
    const result = checkAuthorization("greenhouse", url, "public-api");
    check(`${label} is refused`, result.ok === false, result.ok ? "" : result.reason);
  }

  section("Authorization: attribution and evidence are on record");
  check(
    "a source whose terms require credit records that",
    Boolean(policyFor("remoteok")?.attribution?.includes("link back")),
  );
  check(
    "every policy records when it was reviewed",
    Object.values(SOURCE_POLICIES).every((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.reviewedOn)),
  );
  check(
    "and on what evidence",
    Object.values(SOURCE_POLICIES).every((p) => p.evidence.length > 20),
  );
  check(
    "a blocked source is approved for no method at all",
    policyFor("freshersworld")?.methods.length === 0,
  );
  check("policies describe themselves for the dashboard", describePolicy("nsp").includes("APPROVED"));
  check(
    "an unknown source describes itself as denied",
    describePolicy("whatever").includes("denied"),
  );

  section("Authorization: a grant cannot be forged");
  /*
   * The brand is a module-private symbol, so this object is not a grant
   * however closely it resembles one. Checked at runtime because the
   * compile-time guarantee is the thing being relied on.
   */
  const forged = {
    url: new URL("https://boards-api.greenhouse.io/x"),
    sourceId: "greenhouse",
    method: "public-api",
    policy: policyFor("greenhouse")!,
  };
  const real = authorize("greenhouse", "https://boards-api.greenhouse.io/x", "public-api");
  const brands = Object.getOwnPropertySymbols(real);
  check("a real grant carries a symbol brand", brands.length === 1);
  check(
    "a hand-made object does not",
    Object.getOwnPropertySymbols(forged).length === 0,
  );
}

/* ------------------------------------------------------------------ *
 * Fetching
 * ------------------------------------------------------------------ */

async function fetching() {
  section("Fetcher: the happy path");
  resetDomainState();
  {
    const f = scriptedFetch([html("<html><body>hello</body></html>", { etag: '"v1"' })]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/x", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
    });
    check("a 200 returns its body", out.status === "ok" && out.body.includes("hello"));
    check(
      "the crawler identifies itself",
      f.calls[0]?.headers["User-Agent"]?.includes("JBFinderBot") === true,
    );
  }

  section("Fetcher: conditional requests");
  resetDomainState();
  {
    const store = new MemoryConditionalStore();
    const f1 = scriptedFetch([
      html("body", { etag: '"abc"', "last-modified": "Wed, 10 Dec 2026 00:00:00 GMT" }),
    ]);
    await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/y", "public-api", {
      fetchImpl: f1.impl,
      conditional: store,
      sleepImpl: noSleep,
    });
    check("an ETag is remembered", store.size === 1);

    const f2 = scriptedFetch([new Response(null, { status: 304 })]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/y", "public-api", {
      fetchImpl: f2.impl,
      conditional: store,
      sleepImpl: noSleep,
    });
    check("it is replayed as If-None-Match", f2.calls[0]?.headers["If-None-Match"] === '"abc"');
    check(
      "and Last-Modified as If-Modified-Since",
      f2.calls[0]?.headers["If-Modified-Since"]?.includes("10 Dec 2026") === true,
    );
    /*
     * 304 must be its own outcome. Folded into "ok" with an empty body it
     * would look like a page that lost all its listings.
     */
    check("a 304 is reported as not-modified, not as an empty page", out.status === "not-modified");
  }

  section("Fetcher: redirects are re-authorized at every hop");
  resetDomainState();
  {
    const f = scriptedFetch([
      new Response(null, {
        status: 302,
        headers: { location: "https://boards-api.greenhouse.io/v1/moved" },
      }),
      html("arrived"),
    ]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/a", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
    });
    check("a redirect within approved domains is followed", out.status === "ok");
    check("and counted", out.status === "ok" && out.redirects === 1);
  }
  resetDomainState();
  {
    /*
     * The attack this blocks: one open redirect on an approved host would
     * otherwise carry an authorized crawl anywhere, including to cloud
     * metadata. Following redirects manually is the only way to check.
     */
    const f = scriptedFetch([
      new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }),
      html("should never be read"),
    ]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/b", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
    });
    check("a redirect off the approved domains is refused", out.status === "denied");
    check("and the destination is never fetched", f.count === 1, `${f.count} call(s)`);
  }
  resetDomainState();
  {
    const f = scriptedFetch([
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      }),
      html("never"),
    ]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/c", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
    });
    check("a redirect to cloud metadata is refused", out.status === "denied");
    check("and never fetched", f.count === 1);
  }
  resetDomainState();
  {
    const loop = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://boards-api.greenhouse.io/v1/loop" },
      });
    const f = scriptedFetch([loop, loop, loop, loop, loop, loop, loop, loop]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/loop", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
      maxRedirects: 3,
    });
    check("a redirect loop terminates", out.status === "permanent");
    check("within the hop limit", f.count <= 5, `${f.count} call(s)`);
  }

  section("Fetcher: failures are classified, never flattened");
  resetDomainState();
  {
    const f = scriptedFetch([new Response("nope", { status: 404 })]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/gone", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
    });
    check("a 404 is permanent", out.status === "permanent");
  }
  resetDomainState();
  {
    const f = scriptedFetch([new Response("denied", { status: 403 })]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/forbidden", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
    });
    /*
     * A 403 means "you may not see this", not "there is nothing here".
     * Reporting it as denied is what stops a blocked crawl from reading
     * as an empty one.
     */
    check("a 403 is denied, not an empty success", out.status === "denied");
  }
  resetDomainState();
  {
    const f = scriptedFetch([
      new Response("slow down", { status: 429, headers: { "retry-after": "1" } }),
      html("ok now"),
    ]);
    const delays: number[] = [];
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/429", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
    });
    check("a 429 is retried", out.status === "ok");
    check("and Retry-After is obeyed", delays.includes(1000), delays.join(","));
  }
  resetDomainState();
  {
    const f = scriptedFetch([
      new Response("boom", { status: 503 }),
      new Response("boom", { status: 503 }),
      new Response("boom", { status: 503 }),
    ]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/503", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
      maxRetries: 2,
    });
    check("a persistent 503 ends as transient, not permanent", out.status === "transient");
    check("after the retry budget", f.count === 3, `${f.count} attempt(s)`);
  }
  resetDomainState();
  {
    const f = scriptedFetch([new Error("ECONNRESET"), new Error("ECONNRESET"), html("recovered")]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/flaky", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
      maxRetries: 2,
    });
    check("a network error is retried and can recover", out.status === "ok");
  }

  section("Fetcher: body limits");
  resetDomainState();
  {
    const big = "x".repeat(5000);
    const f = scriptedFetch([html(big)]);
    const out = await fetchAs("greenhouse", "https://boards-api.greenhouse.io/v1/big", "public-api", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
      maxBodyBytes: 1000,
    });
    /*
     * Truncation has to be visible: a cut-off listing page looks exactly
     * like a short one, and a short one is what makes a crawl look
     * complete when it is not.
     */
    check("an oversized body is truncated", out.status === "ok" && out.truncated === true);
    check("and the body is capped", out.status === "ok" && out.body.length <= 1000);
  }

  section("Fetcher: per-domain politeness");
  resetDomainState();
  {
    const f = scriptedFetch([html("a"), html("b")]);
    const waits: number[] = [];
    const grant = authorize("nsp", "https://scholarships.gov.in/All-Scholarships", "public-html");
    await crawlFetch(grant, { fetchImpl: f.impl, sleepImpl: async (ms) => { waits.push(ms); } });
    await crawlFetch(grant, { fetchImpl: f.impl, sleepImpl: async (ms) => { waits.push(ms); } });
    check(
      "a second request to the same host waits for the interval",
      waits.some((w) => w > 1000),
      `waits: ${waits.filter((w) => w > 0).join(",")}`,
    );
  }

  section("Fetcher: logs never carry query strings");
  check(
    "a token in a query string is redacted",
    redact("https://example.com/a?api_key=secret123") === "https://example.com/a?…",
  );
  check("the path is kept", redact("https://example.com/a/b").endsWith("/a/b"));
  check("backoff is bounded and jittered", (() => {
    const v = Array.from({ length: 20 }, () => crawlBackoff(10, 500, 30_000));
    return v.every((x) => x <= 30_000 * 1.2) && new Set(v).size > 1;
  })());

  section("Fetcher: a denial is not a crawl result");
  resetDomainState();
  {
    const f = scriptedFetch([html("never reached")]);
    const out = await fetchAs("freshersworld", "https://www.freshersworld.com/jobs/1", "public-html", {
      fetchImpl: f.impl,
      sleepImpl: noSleep,
    });
    check("a blocked source does not fetch at all", f.count === 0);
    check("and reports denied", out.status === "denied");
  }
}

/* ------------------------------------------------------------------ *
 * Extraction
 * ------------------------------------------------------------------ */

function extraction() {
  section("Extract: JSON-LD is trusted most");
  {
    const page = `<html><head><script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "JobPosting",
      title: "Backend Engineer",
      description: "<p>Build <b>things</b>.</p>",
      datePosted: "2026-12-01",
      validThrough: "2027-01-15",
      employmentType: "FULL_TIME",
      hiringOrganization: { "@type": "Organization", name: "Acme" },
      jobLocation: {
        "@type": "Place",
        address: { "@type": "PostalAddress", addressLocality: "Bengaluru", addressCountry: "India" },
      },
      baseSalary: {
        "@type": "MonetaryAmount",
        currency: "INR",
        value: { "@type": "QuantitativeValue", minValue: 1200000, maxValue: 1800000, unitText: "YEAR" },
      },
    })}</script></head><body></body></html>`;

    const r = extractJsonLd(page, "https://acme.example/jobs/1");
    const j = r.opportunities[0];
    check("a JobPosting is extracted", r.status === "OK" && r.opportunities.length === 1);
    check("title", j?.title === "Backend Engineer");
    check("employer", j?.employer === "Acme");
    check("location and country", j?.location === "Bengaluru, India" && j?.country === "India");
    check("dates become ISO", j?.postedAt?.startsWith("2026-12-01") === true && j?.deadline?.startsWith("2027-01-15") === true);
    check("html in the description is flattened", j?.description === "Build things.");
    /*
     * Compensation is quoted, not computed: turning a range plus a unit
     * into one number invents precision the publisher did not give.
     */
    check("salary is kept verbatim as a range", j?.compensationRaw === "INR 1200000–1800000 YEAR", j?.compensationRaw);
    check("confidence is high for publisher-structured data", (j?.confidence ?? 0) >= 0.9);
  }
  {
    const page = `<html><script type="application/ld+json">{"@type":"Organization","name":"Acme"}</script></html>`;
    check(
      "a non-opportunity type is not extracted",
      extractJsonLd(page, "https://x.example").opportunities.length === 0,
    );
  }
  {
    const page = `<html><script type="application/ld+json">{ not json </script></html>`;
    const r = extractJsonLd(page, "https://x.example");
    check("malformed JSON-LD is reported, not swallowed", r.status === "MALFORMED");
  }
  {
    const page = `<html><script type="application/ld+json">${JSON.stringify({
      "@graph": [{ "@type": "JobPosting", title: "Nested Role", hiringOrganization: "Acme" }],
    })}</script></html>`;
    check("@graph is walked", extractJsonLd(page, "https://x.example").opportunities[0]?.title === "Nested Role");
  }

  section("Extract: RSS and Atom");
  {
    const rss = `<?xml version="1.0"?><rss version="2.0"><channel>
      <item><title>Research Intern</title><link>https://lab.example/jobs/9</link>
      <description><![CDATA[<p>Work on <i>things</i>.</p>]]></description>
      <pubDate>Mon, 01 Dec 2026 10:00:00 GMT</pubDate></item>
      <item><title>Postdoc</title><link>https://lab.example/jobs/10</link></item>
    </channel></rss>`;
    const r = extractFeed(rss, "https://lab.example/feed");
    check("items are extracted", r.status === "OK" && r.opportunities.length === 2);
    check("CDATA is unwrapped and tags stripped", r.opportunities[0]?.description === "Work on things.");
    check("pubDate becomes ISO", r.opportunities[0]?.postedAt?.startsWith("2026-12-01") === true);
    check("item links are returned for follow-up", r.links.length === 2);
    /*
     * A feed reliably gives a title and a link and little else. Scored to
     * say so, so the detail page is fetched rather than the feed's thin
     * entry being published as the whole listing.
     */
    check("confidence is moderate", (r.opportunities[0]?.confidence ?? 1) < 0.8);
  }
  {
    const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry><title>Fellowship 2027</title><link href="https://x.example/f/1"/>
      <updated>2026-11-02T00:00:00Z</updated><summary>Apply now.</summary></entry></feed>`;
    const r = extractFeed(atom, "https://x.example/atom");
    check("Atom entries work too", r.opportunities[0]?.title === "Fellowship 2027");
    check("and the href attribute is read as the link", r.links[0] === "https://x.example/f/1");
  }
  check("a non-feed is declined", extractFeed("<html></html>", "https://x").status === "UNSUPPORTED");

  section("Extract: sitemaps");
  {
    const index = `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://x.example/sitemap-jobs.xml</loc><lastmod>2026-12-01</lastmod></sitemap>
      <sitemap><loc>https://x.example/sitemap-pages.xml</loc></sitemap></sitemapindex>`;
    const r = extractSitemap(index, "https://x.example/sitemap.xml");
    check("an index is recognised", r.isIndex && r.sitemaps.length === 2);
    check("children are returned as links", r.links.length === 2);
    check("lastmod is parsed", r.sitemaps[0]?.lastmod?.startsWith("2026-12-01") === true);
  }
  {
    const urlset = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://x.example/jobs/engineer-123</loc><lastmod>2026-12-10</lastmod></url>
      <url><loc>https://x.example/careers/intern-7</loc></url>
      <url><loc>https://x.example/search/results/page/2</loc></url>
      <url><loc>https://x.example/about-us</loc></url></urlset>`;
    const r = extractSitemap(urlset, "https://x.example/sitemap-jobs.xml");
    check("individual job pages are preferred", r.entries.length === 2, `${r.entries.length}`);
    /*
     * A results page yields a snippet, and the spec is explicit that a
     * snippet is not a description.
     */
    check(
      "search and category pages are left out",
      !r.links.some((l) => l.includes("/search/")) && !r.links.some((l) => l.includes("about-us")),
    );
  }
  check("a non-sitemap is declined", extractSitemap("<html></html>", "https://x").status === "UNSUPPORTED");

  section("Extract: HTML, and knowing when we cannot read it");
  {
    const page = `<html><head><title>Data Analyst — Acme</title>
      <meta property="og:description" content="Join the data team."/>
      <meta property="og:site_name" content="Acme"/></head>
      <body><h1>Data Analyst</h1><p>${"Real prose. ".repeat(80)}</p>
      <a href="/jobs/analyst-2">another</a><a href="/search/results/3">ignore</a></body></html>`;
    const r = extractHtml(page, "https://acme.example/jobs/analyst-1");
    check("semantic HTML yields a candidate", r.status === "OK");
    check("og metadata is used", r.opportunities[0]?.description === "Join the data team.");
    /*
     * Low on purpose: this is inference from presentation markup, not the
     * publisher stating facts, so the classifier should treat it as a
     * candidate rather than a confirmed listing.
     */
    check("confidence stays low for inferred data", (r.opportunities[0]?.confidence ?? 1) <= 0.5);
    check("job-shaped links are followed, index links are not", r.links.length === 1, r.links.join(","));
  }
  {
    const shell = `<!doctype html><html><head><title>Careers</title>
      <script type="module" src="/assets/index-abc.js"></script></head>
      <body><div id="root"></div></body></html>`;
    check("a client-rendered shell is detected", looksClientRendered(shell));
    const r = extractHtml(shell, "https://x.example/careers");
    /*
     * The important half: not EMPTY. An empty result would read as "this
     * careers page has no jobs", which is what retires live listings.
     */
    check("and reported as JS_RENDER_REQUIRED, not EMPTY", r.status === "JS_RENDER_REQUIRED");
    check("with nothing invented", r.opportunities.length === 0);
  }
  {
    const real = `<html><head><title>Role</title></head><body><script></script>
      <p>${"Substantial readable prose about the role. ".repeat(30)}</p></body></html>`;
    check("a real page with scripts is not mistaken for a shell", !looksClientRendered(real));
  }

  section("Extract: PDFs");
  {
    // A tiny PDF with a real, uncompressed text layer.
    const body = `BT /F1 12 Tf (${"Internship notice for the January quarter. Eligibility and deadlines follow. ".repeat(6)}) Tj ET`;
    const pdf = `%PDF-1.4\n1 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj\n`;
    const r = extractPdfText(Buffer.from(pdf, "latin1"), "https://x.example/a.pdf");
    check("a text-layer PDF is extracted", r.status === "OK", r.notes.join("; "));
    check("and the text is carried", r.opportunities[0]?.description?.includes("Internship notice") === true);
  }
  {
    /*
     * A scan: image XObjects, DCTDecode, no text operators. This is the
     * real FSSAI advertisement's shape.
     */
    const scan = `%PDF-1.4\n8 0 obj\n<< /Type /XObject /Subtype /Image /Filter /DCTDecode /Width 1668 >>\nstream\n\xff\xd8\xff\xe0binary\nendstream\nendobj\n`;
    const r = extractPdfText(Buffer.from(scan, "latin1"), "https://x.example/scan.pdf");
    check("a scanned PDF is reported as OCR_REQUIRED", r.status === "OCR_REQUIRED");
    check("nothing is invented from it", r.opportunities.length === 0);
    check("and the note says why", r.notes[0]?.includes("scan") === true);
  }
  check("a non-PDF is declined", extractPdfText(Buffer.from("hello"), "https://x").status === "UNSUPPORTED");

  section("Extract: dispatch picks the right reader");
  check("sitemap", extract("<urlset><url><loc>https://x/jobs/1</loc></url></urlset>", "https://x").status === "OK");
  check("feed", extract("<rss><channel><item><title>T</title></item></channel></rss>", "https://x").status === "OK");
  check(
    "json is left to source connectors",
    extract('{"jobs":[]}', "https://x", "application/json").status === "UNSUPPORTED",
  );
}

/* ------------------------------------------------------------------ *
 * Classification
 * ------------------------------------------------------------------ */

function classification() {
  const candidate = (title: string, description = "", confidence = 0.95) => ({
    title,
    description,
    sourceUrl: "https://x.example/p",
    via: "test",
    confidence,
  });

  section("Classify: categories");
  const cases: [string, string, string][] = [
    ["Software Engineering Intern", "A 6 month internship with a stipend.", "INTERNSHIP"],
    ["Smart India Hackathon 2027", "Teams submit by the deadline. Judging follows.", "HACKATHON"],
    ["National Merit Scholarship", "Eligibility: income limit applies. Tuition covered.", "SCHOLARSHIP"],
    ["Research Fellowship in Climate Policy", "A cohort with a stipend and a mentor.", "FELLOWSHIP"],
    ["PhD Position in Robotics", "Research under a supervisor, publications expected.", "RESEARCH"],
    ["Codeforces Round 900", "Prizes and a leaderboard across rounds.", "COMPETITION"],
  ];
  for (const [title, body, expected] of cases) {
    const r = classify(candidate(title, body));
    check(`"${title.slice(0, 32)}" -> ${expected}`, r.category === expected, String(r.category));
  }

  section("Classify: rejecting what is not an opportunity");
  for (const [title, why] of [
    ["About Us", "marketing"],
    ["Privacy Policy", "legal"],
    ["Blog: how we built our stack", "blog"],
    ["Search Results", "index page"],
    ["Page Not Found", "chrome"],
  ] as [string, string][]) {
    const r = classify(candidate(title, "Some text."));
    check(`"${title}" is rejected (${why})`, r.category === null && Boolean(r.rejected), r.rejected);
  }

  section("Classify: evidence and review routing");
  {
    const strong = classify(
      candidate(
        "Data Science Intern",
        "Apply now. Eligibility: final year students. Last date: 20 January 2027. Stipend provided.",
      ),
    );
    check("a rich posting is confident", strong.confidence >= 0.8, String(strong.confidence));
    check("and is not sent to review", !strong.needsReview);
    check("and shows its reasoning", strong.reasons.length >= 2);
  }
  {
    /*
     * Thin evidence from a weak extractor is exactly the case that should
     * not be published silently — the existing review flow exists for it.
     */
    const weak = classify(candidate("Opportunities", "", 0.4));
    check("a vague page from a weak extractor goes to review", weak.needsReview);
    check("and says why", weak.reasons.some((r) => r.includes("below the publication threshold")));
  }
  {
    const noTitle = classify(candidate(""));
    check("no title is rejected outright", noTitle.rejected === "no title");
  }
}

/* ------------------------------------------------------------------ *
 * Completeness — the lifecycle safeguard
 * ------------------------------------------------------------------ */

function completeness() {
  section("Completeness: a clean crawl");
  {
    const t = new CrawlTracker("demo");
    t.expectAll(["https://x/1", "https://x/2"]);
    t.succeeded("https://x/1");
    t.succeeded("https://x/2");
    t.finish();
    const r = t.report();
    check("a fully fetched crawl is complete", r.complete, r.reasons.join(","));
    check("pages are counted", r.pagesFetched === 2);
    const a = closureAuthority(r, ["a", "b"]);
    check("and it may drive closures", a.mayClose);
  }

  section("Completeness: every way a crawl falls short");
  const incomplete: [string, () => CrawlTracker][] = [
    [
      "a page discovered but never fetched",
      () => {
        const t = new CrawlTracker("d");
        t.expectAll(["https://x/1", "https://x/2"]);
        t.succeeded("https://x/1");
        t.finish();
        return t;
      },
    ],
    [
      "a failed fetch",
      () => {
        const t = new CrawlTracker("d");
        t.expect("https://x/1");
        t.failed_("https://x/1", "503");
        t.finish();
        return t;
      },
    ],
    [
      "a denied fetch",
      () => {
        const t = new CrawlTracker("d");
        t.expect("https://x/1");
        t.succeeded("https://x/1");
        t.deniedBy("https://x/2", "403");
        t.finish();
        return t;
      },
    ],
    [
      "a truncated body",
      () => {
        const t = new CrawlTracker("d");
        t.expect("https://x/1");
        t.succeeded("https://x/1", true);
        t.finish();
        return t;
      },
    ],
    [
      "an extraction failure",
      () => {
        const t = new CrawlTracker("d");
        t.succeeded("https://x/1");
        t.extractionFailed("https://x/1", "malformed");
        t.finish();
        return t;
      },
    ],
    [
      "an abort",
      () => {
        const t = new CrawlTracker("d");
        t.succeeded("https://x/1");
        t.abort("cancelled");
        t.finish();
        return t;
      },
    ],
    [
      "a crawl that never finished",
      () => {
        const t = new CrawlTracker("d");
        t.succeeded("https://x/1");
        return t;
      },
    ],
    [
      "a crawl that fetched nothing",
      () => {
        const t = new CrawlTracker("d");
        t.finish();
        return t;
      },
    ],
  ];

  for (const [label, build] of incomplete) {
    const r = build().report();
    check(`${label} is incomplete`, !r.complete, r.reasons.join(","));
    const a = closureAuthority(r, ["a"]);
    /*
     * The whole point. Any of these must leave existing listings alone:
     * wrongly keeping a stale listing costs one stale row, wrongly
     * closing deletes real opportunities from the product.
     */
    check(`  and may not close listings`, !a.mayClose);
  }

  section("Completeness: a 404 settles an obligation");
  {
    const t = new CrawlTracker("d");
    t.expectAll(["https://x/1", "https://x/2"]);
    t.succeeded("https://x/1");
    t.gone("https://x/2");
    t.finish();
    check("a removed posting does not make the crawl incomplete", t.report().complete);
  }

  section("Completeness: 304 counts as seen");
  {
    const t = new CrawlTracker("d");
    t.expect("https://x/1");
    t.notModified("https://x/1");
    t.finish();
    check("an unchanged page still counts as fetched", t.report().complete);
  }

  section("Completeness: a complete crawl that saw nothing");
  {
    const t = new CrawlTracker("d");
    t.expect("https://x/1");
    t.succeeded("https://x/1");
    t.finish();
    const a = closureAuthority(t.report(), []);
    /*
     * Legitimate in principle — a board really can empty — but
     * indistinguishable from a layout change, and acting on it would
     * retire a source's entire catalogue in one pass.
     */
    check("refuses to close an entire source on zero observations", !a.mayClose);
    check(
      "and says so plainly",
      !a.mayClose && a.why.includes("zero listings"),
      !a.mayClose ? a.why : "",
    );
  }
}

async function main() {
  console.log("Shared crawler: authorization, fetching, extraction, completeness");
  authorization();
  await fetching();
  extraction();
  classification();
  completeness();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

void main();
