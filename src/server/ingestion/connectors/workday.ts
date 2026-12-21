import { SOURCE_META } from "@/lib/sources/catalog";
import { resolveCountry } from "@/server/ingestion/country";
import { classifyIndiaRelevance } from "@/server/ingestion/india-relevance";
import { clean, htmlToText } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Workday, as a generic connector over any tenant's public career site.
 *
 * `POST https://{tenant}.{instance}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs`
 * with `{ appliedFacets, limit, offset, searchText }`.
 *
 * Verified live on 2026-12-21 against six tenants. Everything below that
 * looks like a quirk is one of theirs, measured rather than assumed.
 *
 * ## One board is three coordinates
 *
 * Every other connector here identifies a board with one token. Workday
 * needs three — tenant, instance and site — and none is derivable from
 * the others: Adobe is `adobe.wd5/external_experienced`, Salesforce is
 * `salesforce.wd12/External_Career_Site`. They are packed into the single
 * `boardIdentifier` the schema and the `JobConnector` interface already
 * carry, as `tenant:instance:site`, so no migration is needed.
 *
 * The site segment keeps its case. Workday's own documentation treats it
 * as case-sensitive, and although the one tenant tested happened to
 * accept a lower-cased site, relying on that for every tenant is a guess
 * this does not need to make.
 *
 * ## `total` is only true once
 *
 * The first response carries the real count. Later pages return
 * `total: 0` — measured on NVIDIA, where offset 1990 answered with ten
 * postings and a total of zero. Pagination that re-read `total` each page
 * would stop dead on page two, so it is captured from the first response
 * and never overwritten.
 *
 * ## The 2,000 ceiling
 *
 * Workday will not page past 2,000 results, whatever the board holds.
 * NVIDIA reports `total: 2000` exactly, which is the ceiling rather than
 * a count. A board at the ceiling is reported as truncated in its
 * warnings and health, and is explicitly not claimed to be fully covered.
 *
 * ## Why India is fetched by facet, and why that is not the whole plan
 *
 * A board capped at 200 jobs a run, read in Workday's default order,
 * would be almost entirely American: Cisco's first pages are Texas and
 * North Carolina, and its 343 Indian roles sit far beyond any sane cap.
 * Searching `searchText: "India"` is the obvious fix and the wrong one —
 * it is a free-text match, so it drags in roles that merely mention
 * India and misses Indian roles that do not say the word.
 *
 * The response's own `locationMainGroup` facet is the reliable route. It
 * lists each location the board actually has, as "Bangalore, India" with
 * a tenant-specific id and a count, so the India locations can be read
 * off the board itself and applied as `appliedFacets.locations`. Measured
 * on Cisco: nine Indian locations, 343 postings behind them.
 *
 * That is run as a first pass, and then an unfiltered pass fills the rest
 * of the cap. So the board is never reduced to its Indian rows — the
 * India pass is a priority, not a filter.
 */

/* ------------------------------ the wire ------------------------------ */

interface WorkdayPosting {
  title?: string;
  externalPath?: string;
  locationsText?: string;
  postedOn?: string;
  /** Workday puts the requisition id here, as the first entry. */
  bulletFields?: string[];
}

interface WorkdayFacetValue {
  descriptor?: string;
  id?: string;
  count?: number;
  facetParameter?: string;
  values?: WorkdayFacetValue[];
}

interface WorkdayListResponse {
  total?: number;
  jobPostings?: WorkdayPosting[];
  facets?: WorkdayFacetValue[];
}

interface WorkdayDetailResponse {
  jobPostingInfo?: {
    jobDescription?: string;
    jobReqId?: string;
    timeType?: string;
    location?: string;
    additionalLocations?: string[];
    remoteType?: string;
    startDate?: string;
    postedOn?: string;
    externalUrl?: string;
    country?: { descriptor?: string };
  };
}

/** Workday's own hard ceiling on how deep a search may page. */
export const WORKDAY_RESULT_CEILING = 2000;

/** The page size Workday's own career sites request. */
const PAGE_SIZE = 20;

/**
 * How many jobs one board may contribute per run, unless the caller
 * narrows it further. `runSync` passes its own limit, and the smaller of
 * the two wins.
 */
export const DEFAULT_BOARD_JOB_CAP = Number(
  process.env.WORKDAY_BOARD_JOB_CAP ?? 200,
);

/**
 * How many job-detail requests one board may spend per run.
 *
 * The list endpoint carries no description, employment type or real
 * posting date; the detail endpoint carries all three. Fetching it for
 * every job would mean 200 extra requests per board per run, which is
 * the "one detail request per job" that is not justifiable.
 *
 * So the budget is small and spent where it is worth most: on the
 * India-relevant postings, newest first. Everything else keeps the
 * fields the list gave and states nothing it was not told.
 */
export const DEFAULT_DETAIL_BUDGET = Number(
  process.env.WORKDAY_DETAIL_BUDGET ?? 25,
);

/* --------------------------- board coordinates ------------------------- */

export interface WorkdayBoard {
  tenant: string;
  instance: string;
  site: string;
}

const TENANT = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** `wd1` … `wd103`. Workday numbers its pods; it does not name them. */
const INSTANCE = /^wd\d{1,3}$/;
const SITE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,98}$/;

/**
 * `tenant:instance:site` into its parts, or null.
 *
 * Strict on purpose. These three values are interpolated into a hostname
 * and a path, so anything that is not plainly a tenant, a pod and a site
 * is refused here rather than sent. That is also what keeps the request
 * pointed at `myworkdayjobs.com`: with the host built from a validated
 * tenant and pod, a board identifier cannot redirect it elsewhere.
 */
export function parseBoardIdentifier(raw: string): WorkdayBoard | null {
  const parts = raw.trim().split(":");
  if (parts.length !== 3) return null;

  const [tenant, instance, site] = parts as [string, string, string];
  // The site keeps its case; the other two are lower-case by construction.
  if (!TENANT.test(tenant.toLowerCase())) return null;
  if (!INSTANCE.test(instance.toLowerCase())) return null;
  if (!SITE.test(site)) return null;

  return {
    tenant: tenant.toLowerCase(),
    instance: instance.toLowerCase(),
    site,
  };
}

export function formatBoardIdentifier(board: WorkdayBoard): string {
  return `${board.tenant}:${board.instance}:${board.site}`;
}

export function listEndpoint(board: WorkdayBoard): string {
  return `https://${board.tenant}.${board.instance}.myworkdayjobs.com/wday/cxs/${board.tenant}/${board.site}/jobs`;
}

export function detailEndpoint(
  board: WorkdayBoard,
  externalPath: string,
): string {
  return `https://${board.tenant}.${board.instance}.myworkdayjobs.com/wday/cxs/${board.tenant}/${board.site}${externalPath}`;
}

/**
 * The public page a human applies through.
 *
 * This is the form Workday itself publishes as `externalUrl` on the job
 * detail — host, site, then the posting's own path, with no locale
 * segment. The `/en-US/` form also resolves, but inventing a locale for
 * an Indian listing is a decision this has no business making.
 */
export function applyUrl(board: WorkdayBoard, externalPath: string): string {
  return `https://${board.tenant}.${board.instance}.myworkdayjobs.com/${board.site}${externalPath}`;
}

/* ------------------------------ posted on ------------------------------ */

/**
 * "Posted 2 Days Ago" into a date, when that can be done honestly.
 *
 * Workday states age, not a date. The conversion is arithmetic on our own
 * clock, so the result is derived rather than stated, and the caller
 * records it as such. Anything not of a form measured on a live board —
 * "Posted Today", "Posted Yesterday", "Posted N Days Ago", and the "30+"
 * bucket — returns null rather than a guess.
 *
 * "Posted 30+ Days Ago" deliberately yields nothing. It is a bucket, not
 * a measurement, and turning it into exactly thirty days would invent a
 * precision Workday did not offer.
 */
export function parsePostedOn(
  postedOn: string | undefined,
  now: Date = new Date(),
): { iso: string; days: number } | null {
  const text = clean(postedOn)?.toLowerCase();
  if (!text) return null;
  if (text.includes("+")) return null;

  let days: number | null = null;
  if (/posted\s+today/.test(text)) days = 0;
  else if (/posted\s+yesterday/.test(text)) days = 1;
  else {
    const match = /posted\s+(\d{1,3})\+?\s+days?\s+ago/.exec(text);
    if (match) days = Number(match[1]);
  }

  if (days === null || !Number.isFinite(days)) return null;

  const date = new Date(now.getTime() - days * 86_400_000);
  // Midnight UTC: Workday stated a day, so claiming a time of day would
  // be a precision it never gave.
  date.setUTCHours(0, 0, 0, 0);
  return { iso: date.toISOString(), days };
}

/* ------------------------------- facets -------------------------------- */

/**
 * India, as a whole word.
 *
 * The `\b` is load-bearing and was found the hard way: Cisco's location
 * list contains "Indianapolis, Indiana, US", and a substring match on
 * "india" files 8 Indiana jobs as Indian ones. A word boundary rejects
 * "Indianapolis", "Indiana" and "Indianola" while still matching every
 * real form these boards use — "India", "Remote India", "India,
 * Bengaluru", "India - Bangalore" and "Bangalore, Karnataka, India".
 */
const INDIA_WORD = /\bIndia\b/i;

/** Every leaf of the nested facet tree, with the facet it belongs to. */
function flattenFacets(
  values: WorkdayFacetValue[] | undefined,
  inherited?: string,
): { facetParameter: string; value: WorkdayFacetValue }[] {
  const out: { facetParameter: string; value: WorkdayFacetValue }[] = [];
  for (const value of values ?? []) {
    const parameter = value.facetParameter ?? inherited;
    if (value.values?.length) out.push(...flattenFacets(value.values, parameter));
    else if (value.id && parameter) out.push({ facetParameter: parameter, value });
  }
  return out;
}

export interface IndiaFacet {
  /** The key to send back in `appliedFacets`. */
  facetParameter: string;
  ids: string[];
  descriptors: string[];
  /** What the board's own facet counts add up to. */
  stated: number;
}

/**
 * The board's own India location facet, or null.
 *
 * Read off the response rather than configured, because both the ids and
 * the facet names are per-tenant. Measured across five tenants, which
 * disagree about all of it:
 *
 *  - Cisco and PayPal expose `locations` with "Bangalore, India" and
 *    "Bangalore, Karnataka, India".
 *  - Adobe exposes `locationCountry` with a single "India".
 *  - NVIDIA exposes `locationHierarchy1` with "India", and `locations`
 *    with "India, Bengaluru".
 *  - Salesforce exposes `locations` with "India - Bangalore", and a
 *    country facet whose name is a 70-character custom field.
 *
 * A facet naming the country exactly is preferred: it is one id covering
 * every Indian city including ones absent from the first page's `locations`
 * list, and NVIDIA's country facet finds 231 postings where its city
 * facets find 305 across six entries. Where no such facet exists, every
 * matching city id is applied together.
 */
export function indiaLocationFacets(
  response: WorkdayListResponse,
): IndiaFacet | null {
  const leaves = flattenFacets(response.facets);

  const matches = leaves.filter(
    (leaf) => leaf.value.id && INDIA_WORD.test(leaf.value.descriptor ?? ""),
  );
  if (matches.length === 0) return null;

  const byParameter = new Map<string, typeof matches>();
  for (const match of matches) {
    const list = byParameter.get(match.facetParameter) ?? [];
    list.push(match);
    byParameter.set(match.facetParameter, list);
  }

  const groups = [...byParameter.entries()].map(([facetParameter, entries]) => ({
    facetParameter,
    entries,
    // A facet value that is exactly "India" is the country itself.
    isCountry: entries.some(
      (e) => (e.value.descriptor ?? "").trim().toLowerCase() === "india",
    ),
    stated: entries.reduce((n, e) => n + (e.value.count ?? 0), 0),
  }));

  groups.sort((a, b) => {
    if (a.isCountry !== b.isCountry) return a.isCountry ? -1 : 1;
    return b.stated - a.stated;
  });

  const chosen = groups[0]!;
  const entries = chosen.isCountry
    ? chosen.entries.filter(
        (e) => (e.value.descriptor ?? "").trim().toLowerCase() === "india",
      )
    : chosen.entries;

  return {
    facetParameter: chosen.facetParameter,
    ids: entries.map((e) => e.value.id!).filter(Boolean),
    descriptors: entries.map((e) => e.value.descriptor ?? "").filter(Boolean),
    /*
     * The facets' own figure, not a count of postings. A job listed in
     * two Indian cities is counted under both, so for a city-level facet
     * this is an upper bound and is reported as the board's number
     * rather than as ours.
     */
    stated: entries.reduce((n, e) => n + (e.value.count ?? 0), 0),
  };
}

/* ----------------------------- normalising ----------------------------- */

function describe(
  posting: WorkdayPosting,
  board: WorkdayBoard,
  derived: { iso: string; days: number } | null,
  detail: WorkdayDetailResponse["jobPostingInfo"] | undefined,
): string {
  const lines: string[] = [];

  const description = clean(detail?.jobDescription);
  if (description) lines.push(htmlToText(description));

  const location = clean(posting.locationsText);
  if (location) lines.push(`Location, as listed: ${location}.`);

  const extra = (detail?.additionalLocations ?? [])
    .map((l) => clean(l))
    .filter(Boolean);
  if (extra.length > 0) {
    lines.push(`Additional locations listed: ${extra.join("; ")}.`);
  }

  /*
   * The age is recorded as Workday's own words, and the date beside it
   * is marked as ours. A reader — or a later maintainer — can then tell
   * a posting date the employer published from one this computed.
   */
  const stated = clean(posting.postedOn);
  if (stated && derived) {
    lines.push(
      `${stated}, by the board's own count — read on ${new Date().toISOString().slice(0, 10)}, which places it around ${derived.iso.slice(0, 10)}.`,
    );
  } else if (stated) {
    lines.push(`${stated}, by the board's own count. No exact date was given.`);
  }

  const started = clean(detail?.startDate);
  if (started) lines.push(`Posting start date, as stated: ${started}.`);

  lines.push(
    `Listed on ${board.tenant}'s Workday career site (${board.tenant}.${board.instance}.myworkdayjobs.com).`,
  );

  return lines.join("\n");
}

export function toJob(
  posting: WorkdayPosting,
  board: WorkdayBoard,
  companyName: string,
  detail?: WorkdayDetailResponse["jobPostingInfo"],
  now: Date = new Date(),
): RawJob | null {
  const title = clean(posting.title);
  const path = clean(posting.externalPath);
  if (!title || !path) return null;

  /*
   * The requisition id is stable across re-posts and re-titles; the path
   * carries the title in it, so a retitled job changes path and would
   * otherwise be retired and recreated. The path is the fallback only
   * because every posting has one.
   */
  const requisitionId = clean(detail?.jobReqId ?? posting.bulletFields?.[0]);
  const externalId = requisitionId
    ? `${board.tenant}:${requisitionId}`
    : `${board.tenant}:${path}`;

  const derived = parsePostedOn(posting.postedOn, now);
  const url = applyUrl(board, path);

  /*
   * `timeType` is Workday's "Full time"/"Part time", which is the
   * employment type stated. It only exists on the detail response, so a
   * job read from the list alone states nothing — the catalogue's
   * default for an ATS applies, rather than a guess made here.
   */
  const employmentType = clean(detail?.timeType);

  /*
   * Remote is taken only from Workday's own `remoteType`, never from the
   * word "Remote" appearing in a location. "Remote Alberta" is a place.
   */
  const remoteType = clean(detail?.remoteType);
  const workMode = remoteType && /remote/i.test(remoteType) ? "remote" : undefined;

  return {
    externalId,
    externalUrl: url,
    applicationUrl: url,
    title,
    companyName,
    location: clean(detail?.location ?? posting.locationsText),
    workMode,
    employmentType,
    descriptionHtml: clean(detail?.jobDescription),
    descriptionText: describe(posting, board, derived, detail),
    // Derived from a relative age, and only when that age was explicit.
    postedAt: derived?.iso,
    raw: { ...posting, detail: detail ?? null } as unknown as Record<string, unknown>,
  };
}

/** India as the posting states it, through the shared classifier. */
export function classify(job: RawJob, detail?: WorkdayDetailResponse["jobPostingInfo"]) {
  const statedCountry = clean(detail?.country?.descriptor);
  return classifyIndiaRelevance({
    location: job.location ?? null,
    country: statedCountry ?? (job.location ? resolveCountry(job.location) : null),
    workMode: job.workMode,
    title: job.title,
    description: job.descriptionText ?? null,
  });
}

/* ------------------------------ fetching ------------------------------- */

interface PageResult {
  postings: WorkdayPosting[];
  total: number | null;
  facets: WorkdayFacetValue[] | undefined;
}

async function fetchPage(
  http: HttpClient,
  board: WorkdayBoard,
  offset: number,
  appliedFacets: Record<string, string[]>,
  signal?: AbortSignal,
): Promise<PageResult> {
  if (!http.postJson) {
    throw new Error(
      "Workday needs an HTTP client that can POST; this one cannot. " +
        "The SSRF-safe client is GET/HEAD only and cannot drive this source.",
    );
  }

  const data = await http.postJson<WorkdayListResponse>(
    listEndpoint(board),
    { appliedFacets, limit: PAGE_SIZE, offset, searchText: "" },
    { signal },
  );

  if (!data || !Array.isArray(data.jobPostings)) {
    throw new Error(
      `Workday returned no jobPostings array for ${formatBoardIdentifier(board)} at offset ${offset}.`,
    );
  }

  return {
    postings: data.jobPostings,
    total: typeof data.total === "number" ? data.total : null,
    facets: data.facets,
  };
}

/**
 * Page one search to exhaustion, or to a cap.
 *
 * Stops on an empty page, on reaching the total the first page stated, on
 * the caller's cap, and on Workday's own 2,000 ceiling. The offset
 * advances by what the page actually returned rather than by the page
 * size, because a short page in the middle of a run is a thing Workday
 * does and assuming twenty would skip postings.
 */
async function pageThrough(
  http: HttpClient,
  board: WorkdayBoard,
  appliedFacets: Record<string, string[]>,
  cap: number,
  seen: Set<string>,
  signal?: AbortSignal,
): Promise<{ postings: WorkdayPosting[]; total: number | null; facets: WorkdayFacetValue[] | undefined }> {
  const collected: WorkdayPosting[] = [];
  let offset = 0;
  let total: number | null = null;
  let facets: WorkdayFacetValue[] | undefined;

  while (collected.length < cap && offset < WORKDAY_RESULT_CEILING) {
    const page = await fetchPage(http, board, offset, appliedFacets, signal);

    // Only the first response's total is trustworthy; later pages say 0.
    if (total === null) total = page.total;
    if (!facets) facets = page.facets;

    if (page.postings.length === 0) break;

    for (const posting of page.postings) {
      const path = clean(posting.externalPath);
      if (!path || seen.has(path)) continue;
      seen.add(path);
      collected.push(posting);
      if (collected.length >= cap) break;
    }

    offset += page.postings.length;
    if (total !== null && total > 0 && offset >= total) break;
  }

  return { postings: collected, total, facets };
}

export const workdayConnector: JobConnector = {
  meta: SOURCE_META.workday,

  validateBoard(boardIdentifier) {
    if (!parseBoardIdentifier(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "A Workday board is 'tenant:instance:site', e.g. 'cisco:wd5:Cisco_Careers' " +
          "from https://cisco.wd5.myworkdayjobs.com/Cisco_Careers. The site keeps its capitalisation.",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier: string, http: HttpClient) {
    const board = parseBoardIdentifier(boardIdentifier);
    if (!board) return { ok: false, reason: "Unparseable board identifier." };

    try {
      const page = await fetchPage(http, board, 0, {});
      const count = page.total ?? page.postings.length;
      return count > 0
        ? { ok: true, jobCount: count }
        : { ok: false, jobCount: 0, reason: "Board answered with no postings." };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const { board: ref, http, limit, logger, signal } = ctx;
    const warnings: string[] = [];

    const board = parseBoardIdentifier(ref.boardIdentifier);
    if (!board) {
      throw new Error(
        `Not a Workday board identifier: "${ref.boardIdentifier}". Expected tenant:instance:site.`,
      );
    }

    const companyName = ref.companyName ?? board.tenant;
    const cap = Math.min(limit, DEFAULT_BOARD_JOB_CAP);
    const seen = new Set<string>();

    /* ---- pass one: whatever the board says is in India ---- */

    const first = await fetchPage(http, board, 0, {}, signal);
    const boardTotal = first.total;
    const india = indiaLocationFacets({ facets: first.facets });

    const collected: WorkdayPosting[] = [];

    if (india && india.ids.length > 0) {
      const indiaPass = await pageThrough(
        http,
        board,
        { [india.facetParameter]: india.ids },
        cap,
        seen,
        signal,
      );
      collected.push(...indiaPass.postings);
      warnings.push(
        `India pass via "${india.facetParameter}" (${india.descriptors.join("; ")}): ` +
          `the board's own facets count ${india.stated} posting(s), and ${indiaPass.postings.length} were read.`,
      );
    } else {
      warnings.push(
        "This board's facets name no Indian location, so no India pass was run.",
      );
    }

    /* ---- pass two: the board at large, filling what is left ---- */

    if (collected.length < cap) {
      const generalPass = await pageThrough(
        http,
        board,
        {},
        cap - collected.length,
        seen,
        signal,
      );
      collected.push(...generalPass.postings);
    }

    /* ---- truncation ---- */

    const truncated = (boardTotal ?? 0) >= WORKDAY_RESULT_CEILING;
    if (truncated) {
      warnings.push(
        `TRUNCATED: ${companyName} reports ${boardTotal} postings, which is Workday's ${WORKDAY_RESULT_CEILING}-result ceiling rather than a count. ` +
          "This run is not a complete picture of the board.",
      );
    } else if (boardTotal !== null && collected.length < boardTotal) {
      warnings.push(
        `Read ${collected.length} of ${boardTotal} posting(s); the per-board cap is ${cap}.`,
      );
    }

    /* ---- normalise ---- */

    const now = new Date();
    const jobs: RawJob[] = [];
    let unusable = 0;

    for (const posting of collected) {
      const job = toJob(posting, board, companyName, undefined, now);
      if (!job) {
        unusable++;
        continue;
      }
      jobs.push(job);
    }

    if (unusable > 0) {
      warnings.push(`${unusable} posting(s) lacked a title or a path and were skipped.`);
    }

    /* ---- bounded enrichment, India first ---- */

    const budget = Math.min(DEFAULT_DETAIL_BUDGET, jobs.length);
    let enriched = 0;

    if (budget > 0) {
      const ranked = jobs
        .map((job, index) => ({ job, index, verdict: classify(job) }))
        .filter(
          (entry) =>
            entry.verdict.relevance === "india" ||
            entry.verdict.relevance === "remote-india" ||
            entry.verdict.relevance === "global-india-eligible",
        )
        .slice(0, budget);

      for (const entry of ranked) {
        const raw = entry.job.raw as unknown as WorkdayPosting | undefined;
        const path = clean(raw?.externalPath);
        if (!path) continue;
        try {
          const detail = await http.getJson<WorkdayDetailResponse>(
            detailEndpoint(board, path),
            { signal },
          );
          const info = detail.jobPostingInfo;
          if (!info) continue;
          const better = toJob(
            entry.job.raw as unknown as WorkdayPosting,
            board,
            companyName,
            info,
            now,
          );
          if (better) {
            jobs[entry.index] = better;
            enriched++;
          }
        } catch (error) {
          /*
           * Enrichment is a bonus, never a requirement. A detail request
           * that fails leaves the listing exactly as the list gave it;
           * failing the board over it would turn a richer description
           * into a reason to retire every job on the board.
           */
          logger.debug("workday detail fetch failed", {
            board: ref.boardIdentifier,
            path,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    if (enriched > 0) {
      warnings.push(
        `${enriched} India-relevant posting(s) enriched from the job-detail endpoint (budget ${DEFAULT_DETAIL_BUDGET}).`,
      );
    }

    logger.info("workday fetched", {
      board: ref.boardIdentifier,
      total: boardTotal,
      read: jobs.length,
      truncated,
      enriched,
    });

    return { jobs, warnings };
  },
};
