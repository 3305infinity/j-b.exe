import { SOURCE_META } from "@/lib/sources/catalog";
import {
  employerApproval,
  employerPolicyFor,
  employerSourceId,
  type EmployerApproval,
} from "@/server/crawler/employer-policies";
import {
  extractFeed,
  extractStructured,
  extractSitemap,
  type ExtractedOpportunity,
  type ExtractionResult,
} from "@/server/crawler/extractors";
import { createGatedFetch } from "@/server/crawler/gated-fetch";
import { jobLinksIn, looksLikeOnePosting } from "@/server/discovery/careers";
import { loadEmployerApprovals, methodFor } from "@/server/discovery/careers-leads";
import { createHttpClient } from "@/server/ingestion/http";
import { companyKey, slugify, slugLike } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * One employer's own careers website, as a board.
 *
 * ## Why this is a connector and not a second pipeline
 *
 * Everything downstream of "here are some RawJobs" already exists and is
 * already correct: normalisation, the four-step deduplication ladder,
 * lifecycle, the zero-result closure guard, company linking, the
 * intelligence sweep. Career-page listings need all of it and none of it
 * differently. So this is a connector like Greenhouse is a connector —
 * `careers` is the source, and each employer is a board on it, keyed by
 * its slug. A job found on zepto.com and the same job found later on an
 * ATS meet in the existing dedupe index, not in new code.
 *
 * ## Why it builds its own gated client
 *
 * Every other connector is handed an `http` by `runSync`, and `runSync`
 * only gates when its caller passes a gated `fetchImpl`. For an ATS that
 * is a gap worth closing separately. For an employer's own website it is
 * not acceptable at all: fetching one is permitted only by that
 * employer's individual approval, and a caller who forgets to gate must
 * not be able to cause an unapproved fetch.
 *
 * So the gate is built here, from `careers:<slug>`, and `ctx.http` is
 * deliberately unused. With no approval there is no policy, and with no
 * policy `authorize()` denies every URL — the connector cannot reach the
 * network for an employer nobody approved, no matter who calls it.
 *
 * ## Why an incomplete crawl throws
 *
 * A careers crawl is many fetches: an index, then a page per posting. If
 * half of them fail, returning the half that worked would tell `runSync`
 * that this board now has half as many jobs, and the missing half would
 * be closed. `runSync` already refuses to close anything for a board that
 * threw, so an incomplete crawl throws and keeps the existing listings
 * exactly as they were.
 */

/** How many posting pages one run will fetch from a single employer. */
const MAX_DETAIL_PAGES = 120;

/**
 * The share of posting pages that may fail before the run is unusable.
 *
 * Not zero: one 404 among ninety postings is a vacancy that closed while
 * we were reading, which is normal and should not void the run. Not
 * generous either, because a site rate-limiting us fails many pages at
 * once and that is the case where a partial result does real damage.
 */
const MAX_DETAIL_FAILURE_RATIO = 0.2;

export const careersConnector: JobConnector = {
  meta: SOURCE_META.careers,

  /**
   * Restore each employer's access approval before any board is read.
   *
   * Approvals are access decisions, so they live in memory rather than
   * being cached as data — but a restarted worker would then hold boards
   * it has no policy for and every fetch would be denied. They are
   * rebuilt from the discovery leads that justified them, carrying the
   * same evidence. A board whose lead no longer records the facts is left
   * unapproved and therefore unfetchable, which is the safe direction.
   */
  async prepare(store) {
    const { loaded, unrestored } = await loadEmployerApprovals(store);
    if (unrestored.length > 0) {
      // Surfaced loudly: an unrestored board looks exactly like a broken
      // one, and the two need different fixes.
      console.warn(
        `[careers] ${loaded.length} employer approval(s) restored; ${unrestored.length} could not be:`,
        unrestored.map((u) => `${u.slug} — ${u.reason}`).join("; "),
      );
    }
  },

  validateBoard(boardIdentifier) {
    if (!slugLike(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "A careers board is identified by the employer's slug, e.g. 'zepto' — lowercase letters, digits and dashes.",
      };
    }
    if (!employerApproval(employerSourceId(boardIdentifier))) {
      return {
        ok: false,
        reason: `No approved access policy exists for employer "${boardIdentifier}". Run careers discovery and record the approval before registering the board.`,
      };
    }
    return { ok: true };
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const slug = ctx.board.boardIdentifier;
    const sourceId = employerSourceId(slug);

    const approval = employerApproval(sourceId);
    const policy = employerPolicyFor(sourceId);
    if (!approval || !policy) {
      /*
       * Thrown, never returned empty. An employer whose approval has not
       * been loaded has not been shown to have no jobs.
       */
      throw new Error(
        `No access approval is loaded for "${sourceId}". The board exists but nothing may be fetched from it until its approval is restored.`,
      );
    }

    const warnings: string[] = [];

    /* The gate. Built here so no caller can skip it — see the header. */
    const indexGate = createGatedFetch(sourceId, {
      method: methodFor(approval.jobDataKind),
      signal: ctx.signal,
      onLog: (message, detail) => ctx.logger.warn(message, { detail }),
    });
    const pageGate = createGatedFetch(sourceId, {
      method: "public-html",
      signal: ctx.signal,
      onLog: (message, detail) => ctx.logger.warn(message, { detail }),
    });

    const clientOptions = {
      minIntervalMs: policy.minRequestIntervalMs,
      timeoutMs: policy.timeoutMs,
      maxBodyBytes: policy.maxBodyBytes,
    };
    const indexHttp = createHttpClient({
      ...clientOptions,
      fetchImpl: indexGate.fetchImpl,
    });
    const pageHttp = createHttpClient({
      ...clientOptions,
      fetchImpl: pageGate.fetchImpl,
    });

    const limit = Math.min(ctx.limit, MAX_DETAIL_PAGES);

    /* 1. Read the index the employer published. */
    const index = await readIndex(approval, indexHttp, ctx.signal);
    ctx.logger.debug("careers index read", {
      board: slug,
      kind: approval.jobDataKind,
      status: index.result.status,
      inline: index.result.opportunities.length,
      links: index.result.links.length,
    });
    warnings.push(...index.result.notes.map((n) => `${slug}: ${n}`));

    if (index.result.status === "JS_RENDER_REQUIRED") {
      /*
       * Recorded, not swallowed. This is the single most common reason a
       * real careers page yields nothing, and reporting it as zero jobs
       * would retire every listing this board already has.
       */
      throw new Error(
        `JS_RENDER_REQUIRED: ${approval.careersUrl} draws its listings client-side. No browser is available, so the board's existing listings are left untouched.`,
      );
    }

    /* 2. Postings stated inline on the index. */
    const byUrl = new Map<string, ExtractedOpportunity>();
    for (const posting of index.result.opportunities) {
      const key = identityFor(posting, approval.careersUrl);
      if (!key) continue;
      /*
       * First writer wins. A careers page that lists a vacancy twice —
       * once in a featured block and once in the full list — states the
       * same job twice, and the second copy must not displace the first.
       */
      if (!byUrl.has(key)) byUrl.set(key, posting);
    }

    /* 3. Posting pages the index pointed at. */
    const pending = index.detailUrls
      .map(canonicalUrl)
      .filter((u): u is string => Boolean(u))
      .filter((u) => !byUrl.has(u));

    const toFetch = pending.slice(0, limit);
    if (pending.length > toFetch.length) {
      warnings.push(
        `${slug}: ${pending.length} posting page(s) published, ${toFetch.length} read this run (per-run cap). The rest are not treated as closed.`,
      );
    }

    let detailFailures = 0;
    for (const url of toFetch) {
      if (ctx.signal?.aborted) break;
      try {
        const html = await pageHttp.getText(url, { signal: ctx.signal });
        const detail = extractStructured(html, url);
        if (detail.status === "OK" && detail.opportunities.length > 0) {
          /*
           * A posting page's JSON-LD describes that posting. The first
           * node is the job; later nodes on the same page are usually
           * "related jobs" widgets, which belong to their own URLs and
           * would be attributed to this one.
           */
          byUrl.set(url, { ...detail.opportunities[0]!, sourceUrl: url });
        } else {
          detailFailures++;
          warnings.push(
            `${slug}: ${url} carried no JobPosting data (${detail.status}).`,
          );
        }
      } catch (error) {
        detailFailures++;
        ctx.logger.warn("careers posting page failed", {
          board: slug,
          url,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    /*
     * 4. Was this a complete reading? `runSync` closes listings a source
     *    stopped reporting, so a run that lost a fifth of its pages must
     *    not be allowed to look authoritative.
     */
    if (toFetch.length > 0) {
      const ratio = detailFailures / toFetch.length;
      if (ratio > MAX_DETAIL_FAILURE_RATIO) {
        throw new Error(
          `Incomplete crawl of ${slug}: ${detailFailures} of ${toFetch.length} posting pages could not be read (${Math.round(ratio * 100)}%). Refusing to report a partial catalogue, so nothing is closed.`,
        );
      }
      if (detailFailures > 0) {
        warnings.push(
          `${slug}: ${detailFailures} of ${toFetch.length} posting page(s) could not be read; their listings are left as they were.`,
        );
      }
    }

    if (byUrl.size === 0) {
      /*
       * Nothing readable at all. An employer board that produces no
       * postings is either misconfigured or client-rendered, and either
       * way this is not evidence that their vacancies ended.
       */
      throw new Error(
        `No readable postings at ${approval.careersUrl} (${index.result.status}). Treated as a failed read, not an empty board.`,
      );
    }

    /* 5. Into the shape every other source produces. */
    const jobs: RawJob[] = [];
    for (const [url, posting] of byUrl) {
      const job = toRawJob(url, posting, approval, ctx.board.companyName, warnings);
      if (job) jobs.push(job);
    }

    const m = indexGate.metrics;
    const p = pageGate.metrics;
    ctx.logger.info("careers crawl finished", {
      board: slug,
      fetched: m.pagesFetched + p.pagesFetched,
      denied: m.pagesDenied + p.pagesDenied,
      failed: m.pagesFailed + p.pagesFailed,
      notModified: m.pagesNotModified + p.pagesNotModified,
      jobs: jobs.length,
    });

    return { jobs, warnings };
  },
};

/* ------------------------------------------------------------------ *
 * Reading the index
 * ------------------------------------------------------------------ */

interface IndexRead {
  result: ExtractionResult;
  /** Posting pages worth fetching individually. */
  detailUrls: string[];
}

/**
 * Read whatever the employer publishes, using the Gate 2 extractors.
 *
 * Three shapes, in the order of how much the publisher committed to:
 * JSON-LD on the careers page, a jobs sitemap, or a feed.
 */
async function readIndex(
  approval: EmployerApproval,
  http: HttpClient,
  signal?: AbortSignal,
): Promise<IndexRead> {
  const url = approval.careersUrl;
  const body = await http.getText(url, { signal });

  switch (approval.jobDataKind) {
    case "sitemap": {
      const parsed = extractSitemap(body, url);
      if (parsed.isIndex) {
        return {
          result: {
            status: parsed.status,
            opportunities: [],
            links: [],
            notes: [
              ...parsed.notes,
              "The approved URL is a sitemap index rather than a jobs sitemap; approve the child sitemap that lists postings.",
            ],
          },
          detailUrls: [],
        };
      }
      /*
       * Only the URLs that look like one vacancy. A careers sitemap
       * carries "life at", "benefits" and the listing index alongside
       * the postings, and fetching those would file marketing pages as
       * jobs.
       */
      return {
        result: parsed,
        detailUrls: parsed.entries
          .map((e) => e.loc)
          .filter((loc) => looksLikeOnePosting(loc)),
      };
    }

    case "page-links": {
      /*
       * A listing page. The postings are on the other side of its links,
       * where the employer publishes them as JobPosting data — verified
       * at approval time on a sample, and verified again on every page
       * fetched below.
       */
      const links = jobLinksIn(body, url);
      return {
        result: {
          status: links.length > 0 ? "OK" : "EMPTY",
          opportunities: [],
          links,
          notes:
            links.length > 0
              ? [`${links.length} posting link(s) on the listing page.`]
              : [
                  "The listing page no longer carries posting links. Treated as a failed read, not an emptied board.",
                ],
        },
        detailUrls: links,
      };
    }

    case "feed": {
      const parsed = extractFeed(body, url);
      /*
       * A feed states a title and a link reliably and little else. The
       * item links are followed so the posting page can supply location,
       * deadline and the rest — fields a feed simply does not carry, and
       * which must never be invented to fill the gap.
       */
      return { result: parsed, detailUrls: parsed.links };
    }

    case "json-ld":
    default: {
      const parsed = extractStructured(body, url);
      /*
       * Careers pages come in two shapes. Some embed a full JobPosting
       * per vacancy; those are complete and need no follow-up. Others
       * embed an ItemList of links, in which case the postings arrive
       * from the detail pages.
       */
      const detailUrls = parsed.opportunities
        .map((o) => o.applicationUrl)
        .filter((u): u is string => Boolean(u));

      const thin = parsed.opportunities.filter(
        (o) => !o.description && !o.location,
      ).length;

      return {
        result: parsed,
        // Only chase detail pages for the postings that arrived thin.
        detailUrls: thin > 0 ? detailUrls : [],
      };
    }
  }
}

/* ------------------------------------------------------------------ *
 * Shaping
 * ------------------------------------------------------------------ */

/**
 * The canonical form of a posting URL.
 *
 * This is the board's external id, so it has to be stable across runs: a
 * tracking parameter appended on Tuesday must not create a second copy of
 * Monday's job. Query and fragment are dropped and a trailing slash is
 * normalised; nothing else is touched, because the path is the publisher's
 * own identifier for the posting.
 */
export function canonicalUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    url.search = "";
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.replace(/\/+$/, "");
    }
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The key one posting is held under, and later its external id.
 *
 * Normally the posting's own URL. Some careers pages embed every
 * vacancy's JSON-LD without a `url` on each node, though, and then every
 * posting's `sourceUrl` is the careers page — so keying on that alone
 * would collapse a whole page of vacancies into one listing. In that
 * case the title is appended, which is the only thing distinguishing
 * them and is stable as long as the title is.
 */
function identityFor(
  posting: ExtractedOpportunity,
  careersUrl: string,
): string | null {
  const own = canonicalUrl(posting.applicationUrl);
  if (own) return own;

  const page = canonicalUrl(posting.sourceUrl) ?? canonicalUrl(careersUrl);
  if (!page) return null;

  const title = posting.title?.trim();
  if (!title) return null;
  return `${page}#${slugify(title, 80)}`;
}

/**
 * One extracted posting as a `RawJob`.
 *
 * Nothing absent is filled in. A careers page that does not state a
 * location leaves `location` unset, and the classifier decides what that
 * means — an unknown location stays unknown rather than becoming India.
 */
function toRawJob(
  url: string,
  posting: ExtractedOpportunity,
  approval: EmployerApproval,
  boardCompanyName: string | undefined,
  warnings: string[],
): RawJob | null {
  const title = posting.title?.trim();
  if (!title) return null;

  const expected = boardCompanyName ?? approval.companyName;
  const stated = posting.employer?.trim();

  /*
   * The employer is taken from the publisher when it is recognisably the
   * company whose site this is. When it is not — a staffing page, an
   * embedded partner widget — the approved name is used and the
   * discrepancy is reported, rather than quietly creating a company
   * record from a string on someone else's careers page.
   */
  let companyName = expected;
  if (stated && companyKey(stated) === companyKey(expected)) {
    companyName = stated;
  } else if (stated) {
    warnings.push(
      `${approval.slug}: "${url}" names its employer as "${stated}", not "${expected}". Attributed to "${expected}"; review whether this page carries another company's vacancies.`,
    );
  }

  return {
    externalId: url,
    externalUrl: url,
    // Preserved verbatim. When the publisher gives only one URL, both
    // fields carry it — never a URL we assembled.
    applicationUrl: posting.applicationUrl ?? url,
    title,
    companyName,
    location: posting.location,
    country: posting.country,
    workMode: posting.workMode,
    employmentType: posting.employmentType,
    descriptionText: posting.description,
    postedAt: posting.postedAt,
    deadline: posting.deadline,
    skills: posting.skills?.length ? posting.skills : undefined,
    /*
     * Compensation is carried as the publisher's own words. The
     * intelligence layer parses it; this connector never turns a quoted
     * range into numbers of its own.
     */
    raw: {
      ...posting,
      compensationRaw: posting.compensationRaw,
      discoveredVia: "careers-site",
      extractionConfidence: posting.confidence,
      extractionVia: posting.via,
      approvalEvidence: approval.evidence,
      approvedOn: approval.reviewedOn,
    },
  };
}
