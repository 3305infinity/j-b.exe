import { SOURCE_META } from "@/lib/sources/catalog";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * National Scholarship Portal — Government of India.
 *
 * GET https://scholarships.gov.in/All-Scholarships
 *
 * The catalogue had zero scholarships. This is the source that fixes
 * that, and it is the canonical one: NSP is where the Government of India
 * publishes central-sector scholarship schemes and where students
 * actually apply for them, so it sits upstream of every aggregator that
 * republishes the same schemes.
 *
 * ## Why this is permitted, and what that permits
 *
 * NSP's copyright policy, read on 2026-12-15, says two things:
 *
 *   "Contents of this website may not be reproduced partially or fully,
 *    without due permission from National Scholarships Portal (NSP). If
 *    referred to as a part of another website, the source must be
 *    appropriately acknowledged."
 *
 * The first sentence forbids reproduction. The second expressly
 * contemplates another website *referring* to this content, on condition
 * that the source is acknowledged. Those are different acts, and this
 * connector is firmly on the permitted side of the line:
 *
 *   - It records facts — the scheme's name, the ministry that runs it,
 *     the dates NSP states, and NSP's own links. Facts, and a title, are
 *     what a reference is made of.
 *   - It does **not** copy NSP's descriptive prose. The description
 *     stored here is written by this connector out of those facts.
 *   - Every listing names NSP as the source and links back, which is the
 *     acknowledgement the policy asks for.
 *
 * There is no robots.txt on the host (it answers 404), so nothing is
 * excluded by one. Requests are slow by configuration: this is a
 * government portal serving students, not a CDN.
 *
 * ## Why a listing needs a stated deadline
 *
 * NSP publishes several dates per scheme — when the scheme opens, when
 * student applications close, and three later verification windows for
 * institutes and nodal officers. Only "Student Application Open till" is
 * the date a student can act on, so that is the deadline, and a scheme
 * that does not state one is skipped rather than published open-ended.
 * The verification dates are deliberately ignored: they run weeks past
 * the student deadline, and using one would tell somebody they still had
 * time to apply when they did not.
 */

const LISTING_URL = "https://scholarships.gov.in/All-Scholarships";

/** The only board identifier this connector accepts. */
const BOARD = "schemes";

/**
 * Each scheme is one `row mb-4` block inside a ministry accordion.
 *
 * Matched on the class rather than parsed into a DOM because the page is
 * a 200KB server-rendered template and this connector needs four fields
 * out of it. If the markup changes, the parse yields nothing and the
 * source reports zero — which the lifecycle guard treats as a suspicious
 * response and refuses to mass-close on, rather than silently wiping the
 * only scholarships in the catalogue.
 */
const ROW_DELIMITER = '<div class="row mb-4';

const TITLE = /<h6>([^<]*)<\/h6>/;
const OPEN_FROM = /Scheme\s*Open from\s*:\s*(\d{2}-\d{2}-\d{4})/i;
const APPLY_TILL = /Student Application\s*Open till\s*:\s*(\d{2}-\d{2}-\d{4})/i;
const GUIDELINES = /<a[^>]*href="(https:\/\/scholarships\.gov\.in\/[^"]*\.pdf)"/i;
/** The ministry heading each accordion group is labelled with. */
const MINISTRY = /accordion-button[^>]*>\s*([^<]+?)\s*<\/button>/g;

function decode(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * `DD-MM-YYYY` as NSP writes it, to an ISO instant.
 *
 * Parsed by hand rather than handed to `new Date()`, which reads
 * "01-06-2026" as 6 January in some runtimes and 1 June in others. A
 * scholarship deadline five months wrong is worse than no deadline.
 * Built at UTC midday so a timezone shift cannot roll it onto the
 * neighbouring day.
 */
export function parseIndianDate(value: string): string | null {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value.trim());
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const day = Number(dd);
  const month = Number(mm);
  const year = Number(yyyy);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const at = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  // Rejects 31-02-2026 and friends: the Date would roll into March.
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  return at.toISOString();
}

/**
 * A URL-safe, stable id derived from the scheme's published name.
 *
 * NSP gives no numeric scheme id in the listing markup, so the name is
 * all there is to key on. It is truncated to keep the id manageable —
 * and because two schemes here really can share their first 120
 * characters ("...Scheme For Girl Students ( Technical Degree)" versus
 * "( Technical Diploma)"), a short digest of the full title is appended
 * whenever truncation actually happens. Without it, two different
 * scholarships would collide on one id and the second would silently
 * overwrite the first.
 */
export function schemeId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (slug.length <= 120) return slug;

  // FNV-1a: short, stable across runs, and not a security boundary.
  let hash = 0x811c9dc5;
  for (let i = 0; i < title.length; i++) {
    hash ^= title.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${slug.slice(0, 112)}-${hash.toString(36)}`;
}

export interface NspScheme {
  title: string;
  ministry: string | null;
  opensAt: string | null;
  deadline: string | null;
  guidelinesUrl: string | null;
}

/**
 * Pull the schemes out of the listing page.
 *
 * Exported so the tests can run it over a saved copy of the real page
 * without going near the network.
 */
export function parseSchemes(html: string): NspScheme[] {
  /*
   * Ministry headings and scheme rows are interleaved in document order,
   * so the ministry a scheme belongs to is the last heading before it.
   * Recorded by offset rather than by nesting depth, which is what makes
   * this robust to the accordion markup changing around them.
   */
  const ministries: { at: number; name: string }[] = [];
  for (const m of html.matchAll(MINISTRY)) {
    ministries.push({ at: m.index ?? 0, name: decode(m[1] ?? "") });
  }

  const ministryFor = (offset: number): string | null => {
    let found: string | null = null;
    for (const entry of ministries) {
      if (entry.at > offset) break;
      found = entry.name;
    }
    return found;
  };

  const schemes: NspScheme[] = [];
  let cursor = 0;

  for (const chunk of html.split(ROW_DELIMITER).slice(1)) {
    // Offset of this chunk in the original document, for the ministry lookup.
    cursor = html.indexOf(ROW_DELIMITER, cursor) + ROW_DELIMITER.length;

    const title = TITLE.exec(chunk);
    if (!title) continue;
    const name = decode(title[1] ?? "");
    if (!name) continue;

    const opens = OPEN_FROM.exec(chunk);
    const till = APPLY_TILL.exec(chunk);
    const pdf = GUIDELINES.exec(chunk);

    schemes.push({
      title: name,
      ministry: ministryFor(cursor),
      opensAt: opens ? parseIndianDate(opens[1] ?? "") : null,
      deadline: till ? parseIndianDate(till[1] ?? "") : null,
      guidelinesUrl: pdf ? (pdf[1] ?? null) : null,
    });
  }

  return schemes;
}

/**
 * The stored description.
 *
 * Written here from the facts rather than copied from NSP, which is the
 * distinction the copyright policy turns on. Every line is either a date
 * NSP published, the name of the body running the scheme, or a statement
 * about NSP itself.
 */
function describe(scheme: NspScheme): string {
  const lines: string[] = [];

  lines.push(
    scheme.ministry
      ? `Government of India scholarship scheme administered by ${scheme.ministry}.`
      : "Government of India scholarship scheme.",
  );

  if (scheme.opensAt) {
    lines.push(`Applications open from ${scheme.opensAt.slice(0, 10)}.`);
  }
  if (scheme.deadline) {
    lines.push(`Student applications close ${scheme.deadline.slice(0, 10)}.`);
  }

  lines.push(
    "Applications are made through the National Scholarship Portal. " +
      "Eligibility, income limits and required documents are set out in the " +
      "scheme's own guidelines.",
  );

  if (scheme.guidelinesUrl) {
    lines.push(`Official guidelines: ${scheme.guidelinesUrl}`);
  }

  // The acknowledgement the copyright policy asks for, on every listing.
  lines.push(
    "Source: National Scholarship Portal (scholarships.gov.in), Government of India.",
  );

  return lines.join("\n");
}

function toJob(scheme: NspScheme): RawJob | null {
  // No stated student deadline, no listing. Never inferred from the
  // verification windows, which close weeks later.
  if (!scheme.deadline) return null;

  return {
    externalId: schemeId(scheme.title),
    /*
     * The scheme's own official document when NSP links one, otherwise
     * the portal page it is published on. Neither is synthesised: a
     * scheme with no guidelines link gets the listing page, not a
     * guessed-at per-scheme URL that would 404.
     */
    externalUrl: scheme.guidelinesUrl ?? LISTING_URL,
    // Applications for every NSP scheme are made through the portal.
    applicationUrl: LISTING_URL,
    title: scheme.title,
    // The administering body, as published. Never "Government of India"
    // where NSP named a specific ministry.
    companyName: scheme.ministry ?? "National Scholarship Portal",
    country: "India",
    location: "India",
    employmentType: "Scholarship",
    descriptionText: describe(scheme),
    deadline: scheme.deadline,
    postedAt: scheme.opensAt ?? undefined,
    raw: scheme as unknown as Record<string, unknown>,
  };
}

async function fetchListing(http: HttpClient): Promise<string> {
  return http.getText(LISTING_URL);
}

export const nspConnector: JobConnector = {
  meta: SOURCE_META.nsp,

  validateBoard(boardIdentifier) {
    if (boardIdentifier.trim().toLowerCase() !== BOARD) {
      return {
        ok: false,
        reason: `The National Scholarship Portal has one board: "${BOARD}". It is the whole portal, not an institution.`,
      };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http) {
    const html = await fetchListing(http);
    const schemes = parseSchemes(html);
    if (schemes.length === 0) {
      return {
        ok: false,
        reason:
          "The listing page was reachable but no schemes parsed out of it — the portal's markup has probably changed.",
      };
    }
    return { ok: true, jobCount: schemes.filter((s) => s.deadline).length };
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const html = await fetchListing(ctx.http);
    const schemes = parseSchemes(html);

    if (schemes.length === 0) {
      /*
       * A hard failure rather than an empty success. An empty result
       * would look to the lifecycle pass like every government
       * scholarship closing on the same day, and this is the only source
       * carrying them.
       */
      throw new Error(
        "No schemes parsed from the National Scholarship Portal listing page; the markup has changed.",
      );
    }

    const jobs: RawJob[] = [];
    const seen = new Set<string>();
    let withoutDeadline = 0;
    let duplicates = 0;

    for (const scheme of schemes) {
      if (!scheme.deadline) {
        withoutDeadline++;
        continue;
      }

      const job = toJob(scheme);
      if (!job) continue;

      /*
       * NSP lists a handful of schemes twice, once under each of two
       * administering departments. They are one scheme with one
       * application, so the first wins and the repeat is counted rather
       * than published again.
       */
      if (seen.has(job.externalId)) {
        duplicates++;
        continue;
      }
      seen.add(job.externalId);

      jobs.push(job);
      if (jobs.length >= ctx.limit) break;
    }

    if (withoutDeadline > 0) {
      warnings.push(
        `${withoutDeadline} scheme(s) skipped: NSP states no student application deadline, and one was not inferred from the verification windows.`,
      );
    }
    if (duplicates > 0) {
      warnings.push(
        `${duplicates} scheme(s) listed more than once on the page, kept once.`,
      );
    }

    return { jobs, warnings };
  },
};
