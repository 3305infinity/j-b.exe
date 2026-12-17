import { SOURCE_META } from "@/lib/sources/catalog";
import { clean, htmlToText, toIsoDate } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Remote OK.
 *
 * GET https://remoteok.com/api
 *
 * One unauthenticated endpoint returning the current feed. No key, no
 * paging, no filters — what you get is what is live.
 *
 * ## Their terms, which are a condition of access
 *
 * Remote OK states them in the feed itself, in a legal object that is the
 * first element of the array:
 *
 *   "Please link back (with follow, and without nofollow!) to the URL on
 *    Remote OK and mention Remote OK as a source, so we get traffic back
 *    from your site. If you do not we'll have to suspend API access."
 *
 * So attribution is not a courtesy here, it is the price of the feed.
 * `externalUrl` is the Remote OK listing and the source is credited on
 * every listing, which is what they ask for. Note the "without nofollow"
 * clause: any template rendering these links must not add `rel="nofollow"`.
 *
 * That first legal element is **not a job** and is skipped by id — a
 * detail worth stating because treating it as one would publish a listing
 * whose title is a licence notice.
 *
 * ## What `location` actually holds
 *
 * It is one free-text field doing two jobs. Usually it is an eligibility
 * restriction — "US Only", "UK Only", "Europe", "Worldwide" — and a role
 * marked "US Only" is a remote job an Indian applicant cannot take. But
 * sometimes it is a genuine place, such as "Bengaluru", because the
 * employer really did attach the role to a city.
 *
 * This connector does not try to tell those apart, and deliberately so.
 * It passes the value through exactly as published and lets normalisation
 * decide, which only resolves a country when the text names a real place.
 * That gives the right answer in both cases: "US Only" yields no country,
 * "Bengaluru" yields India.
 *
 * What is never done is inferring India from remoteness. A worldwide
 * remote role is not an Indian opportunity; whether an Indian applicant
 * is eligible for it depends on the restriction, and that is the
 * eligibility layer's judgement to make, not this connector's.
 */

interface RemoteOkEntry {
  /** Present only on the legal notice that heads the array. */
  legal?: string;
  id?: string;
  slug?: string;
  epoch?: number;
  date?: string;
  company?: string;
  position?: string;
  tags?: string[];
  description?: string;
  location?: string;
  apply_url?: string;
  url?: string;
  salary_min?: number;
  salary_max?: number;
}

const FEED = "https://remoteok.com/api";

/** The single feed this connector serves. */
const BOARD = "all";

/**
 * Restrictions that read as "anyone, anywhere".
 *
 * Only these are treated as unrestricted. Everything else — including a
 * blank — is left as stated, because an unknown restriction is not the
 * same as no restriction.
 */
const WORLDWIDE = new Set(["worldwide", "anywhere", "global", "remote"]);

function describe(entry: RemoteOkEntry, restriction: string | undefined): string {
  const parts: string[] = [];

  const body = entry.description ? htmlToText(entry.description) : "";
  if (body) parts.push(body);

  const notes: string[] = [];
  if (restriction) {
    notes.push(
      WORLDWIDE.has(restriction.toLowerCase())
        ? "Remote OK lists this role as open worldwide."
        : `Remote OK lists this role as open to: ${restriction}. Check the original posting before applying.`,
    );
  }

  /*
   * Only quoted when the source gives a real range. Remote OK sends 0/0
   * for most listings, and "0 - 0" would read as an unpaid role.
   */
  const min = entry.salary_min ?? 0;
  const max = entry.salary_max ?? 0;
  if (min > 0 && max > 0) {
    notes.push(`Stated salary range: ${min}–${max} (as published by Remote OK).`);
  }

  // The attribution their terms require, on every listing.
  notes.push("Source: Remote OK (remoteok.com).");

  return [...parts, notes.join("\n")].filter(Boolean).join("\n\n");
}

function toJob(entry: RemoteOkEntry): RawJob | null {
  // The legal notice heading the feed is not a posting.
  if (entry.legal !== undefined || !entry.id) return null;

  const title = clean(entry.position);
  const company = clean(entry.company);
  const url = clean(entry.url);
  if (!title || !company || !url) return null;

  const restriction = clean(entry.location);
  const unrestricted = restriction
    ? WORLDWIDE.has(restriction.toLowerCase())
    : false;

  return {
    externalId: String(entry.id),
    externalUrl: url,
    /*
     * `apply_url` when Remote OK gives one, otherwise their listing page.
     * Their terms require the link back either way, and the listing page
     * always carries the employer's own apply route.
     */
    applicationUrl: clean(entry.apply_url) ?? url,
    title,
    companyName: company,
    /*
     * Passed through as published — see the file header. Not mapped to
     * `country` here: normalisation resolves one only when this text
     * names a real place, so "US Only" stays country-less while
     * "Bengaluru" correctly becomes India. The worldwide values are
     * spelled out so "open to anyone" stays distinguishable from
     * "unstated".
     */
    location: unrestricted ? "Worldwide (remote)" : restriction,
    workMode: "remote",
    employmentType: "Full-time",
    descriptionHtml: entry.description,
    descriptionText: describe(entry, restriction),
    postedAt: toIsoDate(entry.date ?? entry.epoch),
    raw: entry as unknown as Record<string, unknown>,
  };
}

export const remoteOkConnector: JobConnector = {
  meta: SOURCE_META.remoteok,

  validateBoard(boardIdentifier) {
    if (boardIdentifier.trim().toLowerCase() !== BOARD) {
      return {
        ok: false,
        reason: `Remote OK serves one unfiltered feed, so the only board is "${BOARD}".`,
      };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http) {
    try {
      const data = await http.getJson<RemoteOkEntry[]>(FEED);
      const jobs = (Array.isArray(data) ? data : []).filter(
        (e) => toJob(e) !== null,
      );
      if (jobs.length === 0) {
        return { ok: false, reason: "The feed returned no usable postings." };
      }
      return { ok: true, jobCount: jobs.length };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const { http, limit } = ctx;
    const warnings: string[] = [];

    const data = await http.getJson<RemoteOkEntry[]>(FEED, {
      signal: ctx.signal,
    });
    const entries = Array.isArray(data) ? data : [];

    if (entries.length === 0) {
      // Never an empty success: see the other feed connectors.
      throw new Error("The Remote OK feed returned nothing.");
    }

    const jobs: RawJob[] = [];
    const seen = new Set<string>();
    let skipped = 0;

    for (const entry of entries) {
      const job = toJob(entry);
      if (!job) {
        if (entry.legal === undefined) skipped++;
        continue;
      }
      if (seen.has(job.externalId)) continue;
      seen.add(job.externalId);

      jobs.push(job);
      if (jobs.length >= limit) break;
    }

    if (skipped > 0) {
      warnings.push(
        `${skipped} entr(ies) skipped: missing a title, company or link.`,
      );
    }
    if (jobs.length === 0) {
      throw new Error(
        "The Remote OK feed carried entries but none were usable postings.",
      );
    }

    return { jobs, warnings };
  },
};
