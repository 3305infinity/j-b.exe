import { SOURCE_META, type SourceMeta } from "@/lib/sources/catalog";
import { clean, toIsoDate } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Opportunity lists maintained as JSON files in public GitHub repositories.
 *
 * These are not job boards. They are community-curated lists whose authors
 * publish the machine-readable file the site itself renders from, which
 * makes them a feed in everything but name — one HTTP request returns the
 * whole list, with no pagination, no key and no per-listing fetch.
 *
 * ## What is here, and what deliberately is not
 *
 * Two repositories are read:
 *
 *  - `SimplifyJobs/Summer2027-Internships`
 *  - `SimplifyJobs/New-Grad-Positions`
 *
 * A third, `Sarthzk/internship-tracker`, is **not** read. Its LICENSE is
 * explicit: "No license is granted to copy, modify, distribute, host, or
 * use the source code, data or any part of this project, in whole or in
 * part, without prior written permission from the copyright holder."
 * A public repository is not a public licence, and that sentence is a
 * contractual restriction, so the source is registered as awaiting
 * permission rather than implemented. See `SOURCE_BLOCKERS` for the
 * alternative route, which does not depend on their file at all.
 *
 * ## The schema, as it actually is
 *
 * Both Simplify repositories publish the same shape, verified against the
 * live files rather than assumed:
 *
 *   { source, category, company_name, id, title, active, is_visible,
 *     date_updated, date_posted, url, locations[], company_url,
 *     sponsorship, degrees[] }
 *
 * `terms[]` appears in the internships file only. Every field above is
 * present on every record in both files, but presence is not validity, so
 * each one is still checked before use.
 *
 * ## Closed listings
 *
 * `active` is the maintainers' own open/closed flag and `is_visible` is
 * their "show this at all" flag. Only `active && is_visible` records are
 * returned. A listing that goes inactive therefore stops appearing, and
 * the pipeline's ordinary close-missing pass retires it — which is the
 * correct reading of the feed, not an inference about it.
 *
 * That only holds because a failed fetch throws instead of returning an
 * empty list. An empty success here would retire the entire source.
 *
 * ## Overlap with the ATS connectors is the point
 *
 * `url` points at the employer's own posting — Workday, Greenhouse, Ashby,
 * Lever — which is frequently a board the ATS connectors already read. So
 * these sources are deliberately *not* `selfIdentifying`: the shared
 * application-URL rung of the dedupe ladder is what folds the two together,
 * and the store's existing "first source owns its fields" rule keeps a
 * sparse list entry from overwriting a full ATS description.
 */

/** One record as the Simplify repositories publish it. */
interface SimplifyListing {
  source?: string;
  category?: string;
  company_name?: string;
  id?: string;
  title?: string;
  active?: boolean;
  is_visible?: boolean;
  /** Internships file only. e.g. ["Summer 2027"] */
  terms?: string[];
  /** Epoch **seconds**, not milliseconds. */
  date_posted?: number;
  date_updated?: number;
  url?: string;
  locations?: string[];
  company_url?: string;
  sponsorship?: string;
  degrees?: string[];
}

interface SimplifyFeed {
  /** owner/repo, used for attribution and the raw URL. */
  repo: string;
  branch: string;
  path: string;
  /** The single board this source serves. */
  board: string;
  /**
   * What kind of posting the list is *for*. This is the list's own stated
   * scope, not a guess about any one row: a repository of summer
   * internships contains internships. A title saying otherwise still wins,
   * because `classifyType` reads the title first.
   */
  employmentType: string;
  /** Shown on every listing, since these are curated by volunteers. */
  attribution: string;
}

const FEEDS: Record<string, SimplifyFeed> = {
  simplifyinternships: {
    repo: "SimplifyJobs/Summer2027-Internships",
    branch: "dev",
    path: ".github/scripts/listings.json",
    board: "summer2027",
    employmentType: "Internship",
    attribution:
      "Listed by the Summer 2027 Internships list, maintained by the Pitt Computer Science Club and Simplify (github.com/SimplifyJobs/Summer2027-Internships).",
  },
  simplifynewgrad: {
    repo: "SimplifyJobs/New-Grad-Positions",
    branch: "dev",
    path: ".github/scripts/listings.json",
    board: "newgrad",
    employmentType: "Full-time",
    attribution:
      "Listed by the New Grad Positions list, maintained by the Pitt Computer Science Club and Simplify (github.com/SimplifyJobs/New-Grad-Positions).",
  },
};

function rawUrl(feed: SimplifyFeed): string {
  return `https://raw.githubusercontent.com/${feed.repo}/${feed.branch}/${feed.path}`;
}

/**
 * Query parameters that only exist to attribute a click.
 *
 * Deliberately a deny-list, not an allow-list. The parameters these links
 * actually carry are load-bearing — `gh_jid` **is** the Greenhouse job id,
 * `opportunityId` is the Workday one, and `icims`, `token`, `lang` and
 * `needsRedirect` all change what the employer serves. Stripping by
 * pattern would have broken more links than it tidied, so only names that
 * are unambiguously analytics are removed.
 *
 * `ref` is kept on purpose. It is a referral credit on several of these
 * boards rather than a tracker, and these lists are maintained by
 * volunteers who ask to be credited for the traffic.
 */
const TRACKING_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "utm_id", "utm_name", "utm_cid", "utm_reader", "utm_social",
  "gclid", "dclid", "fbclid", "msclkid", "twclid", "igshid", "mc_cid",
  "mc_eid", "_ga", "_gl", "yclid", "wbraid", "gbraid",
]);

/**
 * The employer's own posting URL, with analytics removed.
 *
 * Returns null for anything that is not an absolute http(s) URL, which is
 * the only form a human can apply through. A listing without one is
 * unusable rather than merely incomplete, so the caller rejects it.
 */
export function cleanApplicationUrl(raw: string | undefined): string | null {
  const value = clean(raw);
  if (!value) return null;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname.includes(".")) return null;

  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
  }

  return url.toString();
}

/**
 * Everything the list states, written out, and nothing it does not.
 *
 * The canonical model carries one location, while these records carry an
 * array of them. The first is used as the listing's location because that
 * is the order the maintainers publish, and the complete set is written
 * here so nothing is lost and the India-eligibility pass can still read
 * every place named.
 */
function describe(entry: SimplifyListing, feed: SimplifyFeed): string {
  const lines: string[] = [];

  const category = clean(entry.category);
  if (category) lines.push(`Category, as listed: ${category}.`);

  const terms = (entry.terms ?? []).map((t) => clean(t)).filter(Boolean);
  if (terms.length > 0) lines.push(`Term: ${terms.join(", ")}.`);

  const locations = (entry.locations ?? []).map((l) => clean(l)).filter(Boolean);
  if (locations.length > 1) {
    lines.push(`Locations listed: ${locations.join("; ")}.`);
  }

  const degrees = (entry.degrees ?? []).map((d) => clean(d)).filter(Boolean);
  if (degrees.length > 0) lines.push(`Degrees listed: ${degrees.join(", ")}.`);

  /*
   * "Other" is this field's placeholder — 18,254 of 18,273 records carry
   * it — so quoting it would turn "unstated" into a statement. The other
   * values are real eligibility notes written by the maintainers, and are
   * passed through as their words, not mapped onto an eligibility field.
   */
  const sponsorship = clean(entry.sponsorship);
  if (sponsorship && sponsorship.toLowerCase() !== "other") {
    lines.push(`Sponsorship, as listed: ${sponsorship}.`);
  }

  lines.push(
    "This entry is a community listing, not the employer's own text. Open the original posting for the full description.",
  );
  lines.push(feed.attribution);

  return lines.join("\n");
}

/** Why a record could not be used. Null means it was fine. */
export function rejectionReason(entry: SimplifyListing): string | null {
  if (entry.active !== true) return "marked inactive by the list";
  if (entry.is_visible !== true) return "hidden by the list";
  if (!clean(entry.id)) return "no id";
  if (!clean(entry.title)) return "no title";
  if (!clean(entry.company_name)) return "no company name";
  if (!cleanApplicationUrl(entry.url)) return "no usable application URL";
  return null;
}

export function toJob(
  entry: SimplifyListing,
  feed: SimplifyFeed,
): RawJob | null {
  if (rejectionReason(entry) !== null) return null;

  const title = clean(entry.title)!;
  const company = clean(entry.company_name)!;
  const url = cleanApplicationUrl(entry.url)!;

  const locations = (entry.locations ?? [])
    .map((l) => clean(l))
    .filter((l): l is string => Boolean(l));

  return {
    externalId: String(entry.id),
    /*
     * These lists publish no per-posting page of their own — the README
     * renders a table and links straight out — so the employer's posting
     * is the canonical page, which is what the contract asks for when a
     * source gives only one URL.
     */
    externalUrl: url,
    applicationUrl: url,
    title,
    companyName: company,
    /*
     * First as published. Joining them would read as one place that does
     * not exist, and would feed a comma-separated string into country
     * resolution where a trailing US state code means something quite
     * different. The full list is in the description.
     */
    location: locations[0],
    /*
     * The list states a category, not a working arrangement. `locations`
     * sometimes says "Remote in USA", and `classifyMode` already reads
     * that from the location text — so nothing is asserted here.
     */
    employmentType: feed.employmentType,
    department: clean(entry.category),
    descriptionText: describe(entry, feed),
    /*
     * Epoch **seconds**. Passing the raw number would be read as
     * milliseconds and land in 1970, where the date guard silently drops
     * it — a posting date that disappears rather than fails.
     */
    postedAt:
      typeof entry.date_posted === "number" && entry.date_posted > 0
        ? toIsoDate(entry.date_posted * 1000)
        : undefined,
    raw: entry as unknown as Record<string, unknown>,
  };
}

/**
 * Read one list and shape it.
 *
 * Exported so the verification script can exercise the parse against real
 * fixtures without reaching the network.
 */
export function parseFeed(
  data: unknown,
  feed: SimplifyFeed,
  limit: number,
): ConnectorResult {
  if (!Array.isArray(data)) {
    throw new Error(
      `${feed.repo} did not return a JSON array; the file's shape has changed.`,
    );
  }

  const entries = data as SimplifyListing[];
  if (entries.length === 0) {
    // Never an empty success — see the file header.
    throw new Error(`${feed.repo} returned an empty list.`);
  }

  const jobs: RawJob[] = [];
  const seen = new Set<string>();
  const rejected = new Map<string, number>();
  let duplicateIds = 0;

  /*
   * Sorted by the list's own id before the cap is applied, so a run that
   * cannot read everything reads the *same* subset each time. Without it
   * a reordered file would present a different slice on every sync, and
   * the close-missing pass would churn listings in and out.
   */
  const ordered = [...entries].sort((a, b) =>
    String(a.id ?? "").localeCompare(String(b.id ?? "")),
  );

  for (const entry of ordered) {
    const reason = rejectionReason(entry);
    if (reason) {
      rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
      continue;
    }

    const job = toJob(entry, feed);
    if (!job) continue;

    if (seen.has(job.externalId)) {
      duplicateIds++;
      continue;
    }
    seen.add(job.externalId);

    jobs.push(job);
    if (jobs.length >= limit) break;
  }

  const warnings: string[] = [];
  for (const [reason, count] of [...rejected].sort((a, b) => b[1] - a[1])) {
    warnings.push(`${count} record(s) skipped: ${reason}.`);
  }
  if (duplicateIds > 0) {
    warnings.push(`${duplicateIds} record(s) repeated an id already seen.`);
  }

  const usable = entries.filter((e) => rejectionReason(e) === null).length;
  if (jobs.length < usable) {
    warnings.push(
      `${usable} open listing(s) published, ${jobs.length} read this run (per-run cap). The rest are not treated as closed.`,
    );
  }

  if (jobs.length === 0) {
    throw new Error(
      `${feed.repo} carried ${entries.length} record(s) but none were open, visible and usable.`,
    );
  }

  return { jobs, warnings };
}

function createSimplifyConnector(
  meta: SourceMeta,
  feed: SimplifyFeed,
): JobConnector {
  return {
    meta,

    validateBoard(boardIdentifier) {
      if (boardIdentifier.trim().toLowerCase() !== feed.board) {
        return {
          ok: false,
          reason: `${feed.repo} is one list, so the only board is "${feed.board}".`,
        };
      }
      return { ok: true };
    },

    async probeBoard(_boardIdentifier: string, http: HttpClient) {
      try {
        const data = await http.getJson<unknown>(rawUrl(feed));
        const result = parseFeed(data, feed, Number.MAX_SAFE_INTEGER);
        return { ok: true, jobCount: result.jobs.length };
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
      const data = await ctx.http.getJson<unknown>(rawUrl(feed), {
        signal: ctx.signal,
      });
      return parseFeed(data, feed, ctx.limit);
    },
  };
}

export const simplifyInternshipsConnector = createSimplifyConnector(
  SOURCE_META.simplifyinternships,
  FEEDS.simplifyinternships!,
);

export const simplifyNewGradConnector = createSimplifyConnector(
  SOURCE_META.simplifynewgrad,
  FEEDS.simplifynewgrad!,
);

/** Exported for the verification script. */
export const SIMPLIFY_FEEDS = FEEDS;
export { rawUrl as simplifyRawUrl };
