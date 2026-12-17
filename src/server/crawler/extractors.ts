/**
 * Pluggable extractors.
 *
 * Each turns a fetched document into candidate opportunities, or says
 * honestly that it cannot. The order they are tried in is the order of
 * how much the publisher told us on purpose:
 *
 *   1. JSON-LD `JobPosting` and friends — the publisher's own structured
 *      statement of the facts. Nothing guesses better than this.
 *   2. RSS / Atom — a feed exists to be read.
 *   3. Sitemaps — not listings, but a map of where the listings are.
 *   4. Semantic HTML / Open Graph — inference, clearly labelled as such.
 *   5. Text-layer PDFs.
 *
 * ## Saying "I don't know" is a first-class result
 *
 * Two capabilities are deliberately absent in this gate: OCR for scanned
 * documents and a headless browser for client-rendered pages. The
 * tempting failure here is to return zero listings and move on, which
 * reads downstream as "this page has no opportunities" — and an empty
 * result is what retires live listings. So both cases get their own
 * status, `OCR_REQUIRED` and `JS_RENDER_REQUIRED`, the URL is kept, and
 * nothing is invented or discarded. When the capability arrives, the
 * backlog is already recorded.
 */

export type ExtractionStatus =
  | "OK"
  | "EMPTY"
  | "OCR_REQUIRED"
  | "JS_RENDER_REQUIRED"
  | "UNSUPPORTED"
  | "MALFORMED";

export interface ExtractedOpportunity {
  title: string;
  employer?: string;
  description?: string;
  location?: string;
  country?: string;
  workMode?: "remote" | "hybrid" | "onsite";
  employmentType?: string;
  /** Verbatim as published; never parsed into a number we invented. */
  compensationRaw?: string;
  skills?: string[];
  postedAt?: string;
  deadline?: string;
  applicationUrl?: string;
  sourceUrl: string;
  /** Which extractor produced this, for provenance. */
  via: string;
  /** 0..1 — how much of this is stated versus inferred. */
  confidence: number;
}

export interface ExtractionResult {
  status: ExtractionStatus;
  opportunities: ExtractedOpportunity[];
  /** URLs worth fetching next (sitemap children, feed items, job links). */
  links: string[];
  notes: string[];
}

const empty = (status: ExtractionStatus, note?: string): ExtractionResult => ({
  status,
  opportunities: [],
  links: [],
  notes: note ? [note] : [],
});

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

export function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    /*
     * Inline tags leave a gap where they were — "Build <b>things</b>."
     * becomes "Build things ." — so the space a removed tag introduced
     * before punctuation is closed up again.
     */
    .replace(/\s+([,.;:!?)\]])/g, "$1")
    .replace(/([([])\s+/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** ISO 8601 only when the value really is a date. Never a guess. */
export function toIso(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const at = Date.parse(value);
  if (Number.isNaN(at)) return undefined;
  return new Date(at).toISOString();
}

function asArray<T>(value: T | T[] | undefined | null): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/* ------------------------------------------------------------------ *
 * 1. JSON-LD
 * ------------------------------------------------------------------ */

/** schema.org types we accept as an opportunity. */
const JSONLD_TYPES = new Set([
  "JobPosting",
  "Event",
  "EducationalOccupationalProgram",
  "Course",
  "Hackathon",
]);

interface JsonLdNode {
  "@type"?: string | string[];
  "@graph"?: unknown[];
  [key: string]: unknown;
}

function collectNodes(value: unknown, out: JsonLdNode[], depth = 0): void {
  if (depth > 6 || value == null) return;
  if (Array.isArray(value)) {
    for (const v of value) collectNodes(v, out, depth + 1);
    return;
  }
  if (typeof value !== "object") return;

  const node = value as JsonLdNode;
  out.push(node);
  if (node["@graph"]) collectNodes(node["@graph"], out, depth + 1);
}

function nodeType(node: JsonLdNode): string[] {
  return asArray(node["@type"]).filter(
    (t): t is string => typeof t === "string",
  );
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (value && typeof value === "object") {
    const name = (value as { name?: unknown }).name;
    if (typeof name === "string") return name.trim() || undefined;
  }
  return undefined;
}

function placeOf(node: JsonLdNode): { location?: string; country?: string } {
  const loc = node.jobLocation ?? node.location;
  for (const entry of asArray(loc as unknown)) {
    if (!entry || typeof entry !== "object") continue;
    const address = (entry as { address?: unknown }).address;
    if (address && typeof address === "object") {
      const a = address as Record<string, unknown>;
      const city = typeof a.addressLocality === "string" ? a.addressLocality : undefined;
      const region = typeof a.addressRegion === "string" ? a.addressRegion : undefined;
      const country =
        typeof a.addressCountry === "string"
          ? a.addressCountry
          : textOf(a.addressCountry);
      const parts = [city, region, country].filter(Boolean);
      if (parts.length) return { location: parts.join(", "), country };
    }
    const name = textOf(entry);
    if (name) return { location: name };
  }
  return {};
}

/**
 * Compensation is quoted, never computed.
 *
 * schema.org allows a value, a range, a unit and a currency, in any
 * combination and frequently wrong. Rendering that into one number
 * invents precision the publisher did not offer, so the raw shape is
 * preserved as text and left for a human or the intelligence layer.
 */
function salaryOf(node: JsonLdNode): string | undefined {
  const raw = node.baseSalary;
  if (!raw) return undefined;
  if (typeof raw === "string") return raw;
  if (typeof raw !== "object") return undefined;

  const s = raw as Record<string, unknown>;
  const currency = typeof s.currency === "string" ? s.currency : undefined;
  const value = s.value;
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    const min = v.minValue ?? v.value;
    const max = v.maxValue;
    const unit = typeof v.unitText === "string" ? v.unitText : undefined;
    const span = max != null && max !== min ? `${min}–${max}` : `${min}`;
    if (min == null) return undefined;
    return [currency, span, unit].filter(Boolean).join(" ");
  }
  return undefined;
}

export function extractJsonLd(html: string, sourceUrl: string): ExtractionResult {
  const blocks = [
    ...html.matchAll(
      /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ];
  if (blocks.length === 0) return empty("EMPTY", "No JSON-LD blocks.");

  const nodes: JsonLdNode[] = [];
  let malformed = 0;
  for (const b of blocks) {
    const raw = (b[1] ?? "").trim();
    if (!raw) continue;
    try {
      collectNodes(JSON.parse(raw), nodes);
    } catch {
      malformed++;
    }
  }

  const notes: string[] = [];
  if (malformed) notes.push(`${malformed} JSON-LD block(s) did not parse.`);

  const opportunities: ExtractedOpportunity[] = [];
  for (const node of nodes) {
    const types = nodeType(node);
    if (!types.some((t) => JSONLD_TYPES.has(t))) continue;

    const title = textOf(node.title) ?? textOf(node.name);
    if (!title) continue;

    const { location, country } = placeOf(node);
    const remote = node.jobLocationType === "TELECOMMUTE";
    const description = typeof node.description === "string"
      ? stripTags(node.description)
      : undefined;

    const apply =
      textOf(node.url) ??
      textOf((node.potentialAction as JsonLdNode | undefined)?.target) ??
      undefined;

    opportunities.push({
      title,
      employer: textOf(node.hiringOrganization) ?? textOf(node.organizer),
      description,
      location: remote ? (location ?? "Remote") : location,
      country,
      workMode: remote ? "remote" : undefined,
      employmentType:
        asArray(node.employmentType as string | string[]).filter(
          (v): v is string => typeof v === "string",
        )[0],
      compensationRaw: salaryOf(node),
      skills: asArray(node.skills as string | string[]).filter(
        (v): v is string => typeof v === "string",
      ),
      postedAt: toIso(node.datePosted) ?? toIso(node.startDate),
      deadline: toIso(node.validThrough) ?? toIso(node.applicationDeadline),
      applicationUrl: apply && /^https?:/i.test(apply) ? apply : undefined,
      sourceUrl,
      via: `json-ld:${types.find((t) => JSONLD_TYPES.has(t))}`,
      // The publisher stated these in a machine-readable format on
      // purpose; that is the strongest evidence available short of an API.
      confidence: 0.95,
    });
  }

  if (opportunities.length === 0) {
    return {
      status: malformed > 0 ? "MALFORMED" : "EMPTY",
      opportunities: [],
      links: [],
      notes: [...notes, "No JSON-LD node of a supported type."],
    };
  }

  return { status: "OK", opportunities, links: [], notes };
}

/* ------------------------------------------------------------------ *
 * 1b. Microdata
 * ------------------------------------------------------------------ */

/**
 * schema.org Microdata — the same statement as JSON-LD, inline.
 *
 * `<div itemscope itemtype="http://schema.org/JobPosting">` with
 * `itemprop` attributes is the older of the two schema.org encodings and
 * is still what several large career platforms emit. It is published for
 * exactly the same reason and read by the same consumers, so it carries
 * the same weight here: a publisher's deliberate machine-readable
 * statement, not our inference from their layout.
 *
 * This matters more in India than the ratio of the two formats
 * elsewhere would suggest. The platform behind several of the largest
 * Indian IT employers' career sites emits Microdata and no JSON-LD at
 * all, so without this they read as pages with no job data.
 *
 * Parsed without a DOM, which bounds what can be claimed: the scope of
 * an item is taken as the element it opens, found by counting nested
 * tags of the same name. Nested items of a *different* type are not
 * resolved, so `hiringOrganization` arrives only when it is given as a
 * plain property.
 */
export function extractMicrodata(
  html: string,
  sourceUrl: string,
): ExtractionResult {
  const opportunities: ExtractedOpportunity[] = [];

  const scopes = [
    ...html.matchAll(
      /<([a-z][a-z0-9]*)\b[^>]*itemtype=["']https?:\/\/schema\.org\/([A-Za-z]+)["'][^>]*>/gi,
    ),
  ];

  for (const scope of scopes) {
    const type = scope[2]!;
    if (!JSONLD_TYPES.has(type)) continue;

    const tag = scope[1]!;
    const inner = innerHtmlAt(html, scope.index! + scope[0].length, tag);
    if (inner === null) continue;

    const props = microdataProps(inner);
    const title = props.title ?? props.name;
    if (!title) continue;

    const location =
      props.jobLocation ??
      props.addressLocality ??
      joinDefined([props.addressLocality, props.addressRegion, props.addressCountry]);

    opportunities.push({
      title,
      employer: props.hiringOrganization ?? props.organizer,
      description: props.description,
      location,
      country: props.addressCountry,
      workMode: props.jobLocationType === "TELECOMMUTE" ? "remote" : undefined,
      employmentType: props.employmentType,
      compensationRaw: props.baseSalary ?? props.salaryCurrency,
      skills: props.skills ? [props.skills] : [],
      postedAt: toIso(props.datePosted) ?? toIso(props.startDate),
      deadline: toIso(props.validThrough),
      applicationUrl:
        props.url && /^https?:/i.test(props.url) ? props.url : undefined,
      sourceUrl,
      via: `microdata:${type}`,
      /*
       * A shade below JSON-LD. Not because the publisher meant it less,
       * but because reading it without a DOM resolves fewer of its
       * properties, so more of the record is absent rather than stated.
       */
      confidence: 0.9,
    });
  }

  if (opportunities.length === 0) {
    return empty("EMPTY", "No schema.org Microdata of a supported type.");
  }

  return {
    status: "OK",
    opportunities,
    links: [],
    notes: [`${opportunities.length} Microdata item(s).`],
  };
}

/** The inner HTML of the element opening at `from`, by tag-depth counting. */
function innerHtmlAt(html: string, from: number, tag: string): string | null {
  const open = new RegExp(`<${tag}\\b`, "gi");
  const close = new RegExp(`</${tag}\\s*>`, "gi");
  open.lastIndex = from;
  close.lastIndex = from;

  let depth = 1;
  let cursor = from;
  // Bounded: a job posting is not megabytes, and an unclosed tag must
  // not turn this into a scan of the whole document for every item.
  const limit = Math.min(html.length, from + 400_000);

  for (let guard = 0; guard < 5000; guard++) {
    open.lastIndex = cursor;
    close.lastIndex = cursor;
    const nextOpen = open.exec(html);
    const nextClose = close.exec(html);

    if (!nextClose || nextClose.index > limit) return null;

    if (nextOpen && nextOpen.index < nextClose.index) {
      depth++;
      cursor = nextOpen.index + nextOpen[0].length;
      continue;
    }

    depth--;
    if (depth === 0) return html.slice(from, nextClose.index);
    cursor = nextClose.index + nextClose[0].length;
  }
  return null;
}

/**
 * Every `itemprop` in this fragment, as name → value.
 *
 * First occurrence wins: a page that repeats `title` in a breadcrumb
 * after stating it in the heading should not have the breadcrumb
 * overwrite the heading.
 */
function microdataProps(fragment: string): Record<string, string> {
  const props: Record<string, string> = {};

  for (const m of fragment.matchAll(
    /<([a-z][a-z0-9]*)\b([^>]*\bitemprop=["']([^"']+)["'][^>]*)>/gi,
  )) {
    const [, tag, attrs, rawName] = m;
    for (const name of rawName!.trim().split(/\s+/)) {
      if (props[name]) continue;

      const content = /\bcontent=["']([^"']*)["']/i.exec(attrs!)?.[1];
      const datetime = /\bdatetime=["']([^"']*)["']/i.exec(attrs!)?.[1];
      const href =
        /^(?:a|link)$/i.test(tag!) ? /\bhref=["']([^"']*)["']/i.exec(attrs!)?.[1] : undefined;

      let value = content ?? datetime ?? href;
      if (value === undefined) {
        const body = innerHtmlAt(fragment, m.index! + m[0].length, tag!);
        value = body === null ? undefined : stripTags(body);
      }

      const cleaned = value ? decodeEntities(value).trim() : "";
      if (cleaned) props[name] = cleaned.slice(0, 20_000);
    }
  }

  return props;
}

/**
 * Whichever schema.org encoding this page uses.
 *
 * Callers that ask "did the publisher state these facts for machines?"
 * should use this rather than either extractor alone — the answer is yes
 * in both encodings, and which one a platform chose says nothing about
 * intent.
 */
export function extractStructured(
  html: string,
  sourceUrl: string,
): ExtractionResult {
  const jsonLd = extractJsonLd(html, sourceUrl);
  if (jsonLd.status === "OK" && jsonLd.opportunities.length > 0) return jsonLd;

  const microdata = extractMicrodata(html, sourceUrl);
  if (microdata.status === "OK" && microdata.opportunities.length > 0) {
    return microdata;
  }

  // Report the more informative of the two failures.
  return jsonLd.status === "MALFORMED" ? jsonLd : microdata;
}

function joinDefined(parts: (string | undefined)[]): string | undefined {
  const kept = parts.filter((p): p is string => Boolean(p));
  return kept.length ? kept.join(", ") : undefined;
}

/* ------------------------------------------------------------------ *
 * 2. RSS / Atom
 * ------------------------------------------------------------------ */

function tag(xml: string, name: string): string | undefined {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(xml);
  if (!m) return undefined;
  const raw = (m[1] ?? "").trim();
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(raw);
  return decodeEntities(cdata ? cdata[1]!.trim() : raw) || undefined;
}

export function extractFeed(xml: string, sourceUrl: string): ExtractionResult {
  const isFeed = /<rss[\s>]|<feed[\s>]/i.test(xml);
  if (!isFeed) return empty("UNSUPPORTED", "Not an RSS or Atom document.");

  const entries = [
    ...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi),
    ...xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi),
  ].map((m) => m[0]);

  if (entries.length === 0) return empty("EMPTY", "Feed carried no entries.");

  const opportunities: ExtractedOpportunity[] = [];
  const links: string[] = [];

  for (const entry of entries) {
    const title = tag(entry, "title");
    let link = tag(entry, "link");
    if (!link) {
      // Atom puts it in an attribute.
      link = /<link[^>]+href=["']([^"']+)["']/i.exec(entry)?.[1];
    }
    if (!title) continue;
    if (link) links.push(link);

    const description =
      tag(entry, "content:encoded") ?? tag(entry, "description") ?? tag(entry, "summary");

    opportunities.push({
      title,
      description: description ? stripTags(description) : undefined,
      postedAt:
        toIso(tag(entry, "pubDate")) ??
        toIso(tag(entry, "published")) ??
        toIso(tag(entry, "updated")),
      applicationUrl: link && /^https?:/i.test(link) ? link : undefined,
      sourceUrl,
      via: "feed",
      /*
       * A feed states a title and a link reliably and almost nothing else
       * reliably — no location, no deadline, no employer. Scored to say
       * so, and the item link is returned so the detail page can be
       * fetched for the rest.
       */
      confidence: 0.6,
    });
  }

  return {
    status: opportunities.length ? "OK" : "EMPTY",
    opportunities,
    links,
    notes: [`${entries.length} feed entr(ies).`],
  };
}

/* ------------------------------------------------------------------ *
 * 3. Sitemaps
 * ------------------------------------------------------------------ */

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
}

export interface SitemapResult extends ExtractionResult {
  /** Child sitemaps, when this was an index. */
  sitemaps: SitemapEntry[];
  entries: SitemapEntry[];
  isIndex: boolean;
}

/** Path shapes that usually mean "one job", as opposed to a search page. */
const JOB_URL_HINTS =
  /\/(jobs?|careers?|vacanc(?:y|ies)|openings?|positions?|internships?|opportunit(?:y|ies)|fellowships?|scholarships?)\//i;
const LISTING_PAGE_HINTS = /\/(search|results?|browse|category|tag|page)\//i;

/** Takes a source URL it does not use, so every extractor shares one shape. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function extractSitemap(xml: string, sourceUrl: string): SitemapResult {
  const base: SitemapResult = {
    status: "EMPTY",
    opportunities: [],
    links: [],
    notes: [],
    sitemaps: [],
    entries: [],
    isIndex: false,
  };

  if (!/<(urlset|sitemapindex)[\s>]/i.test(xml)) {
    return { ...base, status: "UNSUPPORTED", notes: ["Not a sitemap document."] };
  }

  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const blocks = [
    ...xml.matchAll(/<(?:url|sitemap)[\s>][\s\S]*?<\/(?:url|sitemap)>/gi),
  ].map((m) => m[0]);

  const entries: SitemapEntry[] = [];
  for (const b of blocks) {
    const loc = tag(b, "loc");
    if (!loc) continue;
    entries.push({ loc, lastmod: toIso(tag(b, "lastmod")) });
  }

  if (entries.length === 0) {
    return { ...base, isIndex, notes: ["Sitemap carried no <loc> entries."] };
  }

  if (isIndex) {
    return {
      ...base,
      status: "OK",
      isIndex: true,
      sitemaps: entries,
      links: entries.map((e) => e.loc),
      notes: [`Sitemap index with ${entries.length} child sitemap(s).`],
    };
  }

  /*
   * Individual job pages are preferred over search and category pages:
   * a results page gives a snippet, and a snippet is not a description.
   */
  const jobUrls = entries.filter(
    (e) => JOB_URL_HINTS.test(e.loc) && !LISTING_PAGE_HINTS.test(e.loc),
  );
  const chosen = jobUrls.length ? jobUrls : entries;

  return {
    ...base,
    status: "OK",
    isIndex: false,
    entries: chosen,
    links: chosen.map((e) => e.loc),
    notes: [
      `${entries.length} URL(s); ${jobUrls.length} look like individual opportunity pages.`,
    ],
    sitemaps: [],
  };
}

/* ------------------------------------------------------------------ *
 * 4. Semantic HTML / Open Graph, and the JS-shell detector
 * ------------------------------------------------------------------ */

function meta(html: string, property: string): string | undefined {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']*)["']`,
    "i",
  );
  const m = re.exec(html) ?? null;
  if (m?.[1]) return decodeEntities(m[1]).trim() || undefined;

  const reversed = new RegExp(
    `<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${property}["']`,
    "i",
  );
  const m2 = reversed.exec(html);
  return m2?.[1] ? decodeEntities(m2[1]).trim() || undefined : undefined;
}

/**
 * Does this look like a client-rendered shell?
 *
 * The signature is a page with scripts and a mount point but essentially
 * no prose. Judged on visible text length rather than on framework
 * fingerprints, which change faster than this code would.
 */
export function looksClientRendered(html: string): boolean {
  const text = stripTags(html);
  if (text.length > 600) return false;

  const hasScript = /<script[\s>]/i.test(html);
  const hasMount =
    /<div[^>]+id=["'](root|app|__next|__nuxt)["']/i.test(html) ||
    /<body[^>]*>\s*<div[^>]*>\s*<\/div>/i.test(html);

  return hasScript && (hasMount || text.length < 200);
}

export function extractHtml(html: string, sourceUrl: string): ExtractionResult {
  // Structured data first: if the publisher stated it, use that.
  const structured = extractJsonLd(html, sourceUrl);
  if (structured.status === "OK") return structured;

  // The same statement in the other schema.org encoding.
  const microdata = extractMicrodata(html, sourceUrl);
  if (microdata.status === "OK") return microdata;

  if (looksClientRendered(html)) {
    /*
     * Not an empty page — a page we cannot read yet. Recorded as such so
     * it can be revisited when rendering is available, and so no caller
     * concludes there is nothing here.
     */
    return {
      status: "JS_RENDER_REQUIRED",
      opportunities: [],
      links: [],
      notes: [
        "Client-rendered shell: scripts and a mount point but no readable listing text.",
      ],
    };
  }

  const title =
    meta(html, "og:title") ??
    tag(html, "title") ??
    /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1];

  if (!title) return empty("EMPTY", "No title found.");

  const description = meta(html, "og:description") ?? meta(html, "description");
  const body = stripTags(html);

  const links = [
    ...new Set(
      [...html.matchAll(/<a[^>]+href=["']([^"'#]+)["']/gi)]
        .map((m) => m[1]!)
        .filter((h) => JOB_URL_HINTS.test(h) && !LISTING_PAGE_HINTS.test(h))
        .map((h) => {
          try {
            return new URL(h, sourceUrl).toString();
          } catch {
            return "";
          }
        })
        .filter(Boolean),
    ),
  ];

  return {
    status: "OK",
    opportunities: [
      {
        title: stripTags(title),
        employer: meta(html, "og:site_name"),
        description: description ?? (body.length > 80 ? body.slice(0, 4000) : undefined),
        applicationUrl: sourceUrl,
        sourceUrl,
        via: "html",
        /*
         * Everything above is inference from presentation markup rather
         * than a statement of fact, so this is scored low enough that the
         * classifier treats it as a candidate needing review rather than
         * a confirmed listing.
         */
        confidence: 0.4,
      },
    ],
    links,
    notes: ["Derived from page metadata; not publisher-structured data."],
  };
}

/* ------------------------------------------------------------------ *
 * 5. PDFs
 * ------------------------------------------------------------------ */

/**
 * Pull the text layer out of a PDF, if it has one.
 *
 * Deliberately minimal: uncompressed and Flate-compressed content streams
 * are read for text-showing operators. That covers PDFs generated from a
 * word processor, which is what a government circular usually is when it
 * is not a scan.
 *
 * A scan has no text layer at all — the page is one image. There is no
 * way to read it without OCR, and this gate has no OCR, so that case is
 * reported as `OCR_REQUIRED` rather than as an empty document.
 */
export function extractPdfText(
  bytes: Uint8Array,
  sourceUrl: string,
): ExtractionResult {
  const latin = Buffer.from(bytes).toString("latin1");

  if (!latin.startsWith("%PDF")) {
    return empty("UNSUPPORTED", "Not a PDF.");
  }

  const text = pdfTextLayer(latin);
  const imageOnly = /\/Subtype\s*\/Image/.test(latin);

  /*
   * "Insufficient" rather than "absent": a scanned circular often carries
   * a few characters of stamp or header text, which would otherwise look
   * like a successful extraction of an almost-empty document.
   */
  if (text.trim().length < 200) {
    if (imageOnly || /\/(DCTDecode|CCITTFaxDecode|JPXDecode)/.test(latin)) {
      return {
        status: "OCR_REQUIRED",
        opportunities: [],
        links: [],
        notes: [
          `PDF has no usable text layer (${text.trim().length} chars) and contains images — it is a scan. Source kept for OCR.`,
        ],
      };
    }
    return empty("EMPTY", `PDF text layer too short (${text.trim().length} chars).`);
  }

  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const title = lines.find((l) => l.length > 12 && l.length < 200) ?? lines[0]!;

  return {
    status: "OK",
    opportunities: [
      {
        title,
        description: text.slice(0, 8000),
        applicationUrl: sourceUrl,
        sourceUrl,
        via: "pdf-text",
        confidence: 0.5,
      },
    ],
    links: [],
    notes: [`Extracted ${text.length} characters of text layer.`],
  };
}

function pdfTextLayer(latin: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const zlib = require("node:zlib") as typeof import("node:zlib");

  const streams: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin))) {
    const start = m.index + m[0].length;
    const end = latin.indexOf("endstream", start);
    if (end < 0) continue;
    const raw = latin.slice(start, end);
    try {
      streams.push(
        zlib.inflateSync(Buffer.from(raw, "latin1")).toString("latin1"),
      );
    } catch {
      // Not compressed, or a compression we do not handle.
      streams.push(raw);
    }
  }

  const out: string[] = [];
  for (const s of streams) {
    if (!/\b(Tj|TJ)\b/.test(s)) continue;
    for (const piece of s.matchAll(/\((?:[^()\\]|\\.)*\)/g)) {
      const body = piece[0].slice(1, -1).replace(/\\([()\\])/g, "$1");
      if (body.trim()) out.push(body);
    }
    out.push("\n");
  }

  return out.join(" ").replace(/[ \t]+/g, " ").replace(/\n /g, "\n");
}

/* ------------------------------------------------------------------ *
 * Dispatch
 * ------------------------------------------------------------------ */

/** Choose an extractor from the content type and the body itself. */
export function extract(
  body: string,
  sourceUrl: string,
  contentType = "",
): ExtractionResult {
  const ct = contentType.toLowerCase();

  if (ct.includes("pdf") || body.startsWith("%PDF")) {
    return extractPdfText(Buffer.from(body, "latin1"), sourceUrl);
  }
  if (/<(urlset|sitemapindex)[\s>]/i.test(body)) {
    return extractSitemap(body, sourceUrl);
  }
  if (/<rss[\s>]|<feed[\s>]/i.test(body)) {
    return extractFeed(body, sourceUrl);
  }
  if (ct.includes("json") || /^\s*[[{]/.test(body)) {
    return empty(
      "UNSUPPORTED",
      "JSON endpoint: handled by a source-specific connector, not the generic extractor.",
    );
  }
  return extractHtml(body, sourceUrl);
}
