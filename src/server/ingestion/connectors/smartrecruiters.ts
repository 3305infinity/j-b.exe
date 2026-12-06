import { SOURCE_META } from "@/lib/sources/catalog";
import { clean, htmlToText, slugLike, toIsoDate } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * SmartRecruiters Posting API.
 *
 * GET https://api.smartrecruiters.com/v1/companies/{company}/postings
 * GET https://api.smartrecruiters.com/v1/companies/{company}/postings/{id}
 *
 * The list endpoint returns summaries only; the detail endpoint carries the
 * job description, so one extra call per posting is required to get it.
 *
 * That call used to be capped at 25 per run, which meant a 656-posting board
 * landed with 26 descriptions and 630 listings carrying no requirements, no
 * skills and no pay — indistinguishable in the UI from a job the employer
 * described poorly. Greenhouse already fetches detail for every posting, and
 * nothing about this API makes it more expensive, so the cap now sits high
 * enough to be a runaway guard rather than a coverage ceiling. `maxItemsPerRun`
 * is the real bound on a run; this is a second seatbelt.
 *
 * Failures on a detail call stay non-fatal — a listing without its
 * description is still worth having, it is just worth far less.
 *
 * The endpoint is paginated via `offset`/`limit` with a 100-item maximum.
 */

interface SrLocation {
  city?: string;
  region?: string;
  country?: string;
  remote?: boolean;
}

interface SrPosting {
  id: string;
  name: string;
  ref?: string;
  releasedDate?: string;
  location?: SrLocation;
  department?: { label?: string };
  function?: { label?: string };
  typeOfEmployment?: { label?: string };
  applyUrl?: string;
  company?: { identifier?: string; name?: string };
}

interface SrListResponse {
  offset?: number;
  limit?: number;
  totalFound?: number;
  content?: SrPosting[];
}

interface SrSection {
  title?: string;
  text?: string;
}

interface SrDetail {
  id: string;
  jobAd?: {
    sections?: {
      companyDescription?: SrSection;
      jobDescription?: SrSection;
      qualifications?: SrSection;
      additionalInformation?: SrSection;
    };
  };
}

const BASE = "https://api.smartrecruiters.com/v1/companies";
const PAGE_SIZE = 100;
const DETAIL_LIMIT = Number(process.env.SMARTRECRUITERS_DETAIL_LIMIT ?? 1000);

function postingUrl(company: string, posting: SrPosting): string {
  return (
    posting.applyUrl ??
    `https://jobs.smartrecruiters.com/${encodeURIComponent(company)}/${encodeURIComponent(posting.id)}`
  );
}

export const smartRecruitersConnector: JobConnector = {
  meta: SOURCE_META.smartrecruiters,

  validateBoard(boardIdentifier) {
    if (!slugLike(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "SmartRecruiters company identifiers are alphanumeric, e.g. the 'Ubisoft' in jobs.smartrecruiters.com/Ubisoft",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier: string, http: HttpClient) {
    try {
      const data = await http.getJson<SrListResponse>(
        `${BASE}/${encodeURIComponent(boardIdentifier)}/postings?limit=1`,
      );
      const total = data.totalFound ?? 0;
      return total > 0
        ? { ok: true, jobCount: total }
        : { ok: false, jobCount: 0, reason: "No postings returned" };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const { board, http, limit, logger } = ctx;
    const warnings: string[] = [];
    const company = board.boardIdentifier;

    const postings: SrPosting[] = [];
    let offset = 0;

    // Paginate until we hit the cap, run out, or stop making progress.
    while (postings.length < limit) {
      const pageSize = Math.min(PAGE_SIZE, limit - postings.length);
      const page = await http.getJson<SrListResponse>(
        `${BASE}/${encodeURIComponent(company)}/postings?limit=${pageSize}&offset=${offset}`,
        { signal: ctx.signal },
      );

      const content = page.content ?? [];
      if (content.length === 0) break;

      postings.push(...content);
      offset += content.length;

      if (page.totalFound !== undefined && offset >= page.totalFound) break;
    }

    logger.debug("smartrecruiters fetched", {
      board: company,
      count: postings.length,
    });

    const jobs: RawJob[] = [];
    let detailFetches = 0;

    for (const posting of postings) {
      if (!posting.id || !posting.name) {
        warnings.push(
          `Skipped a SmartRecruiters posting missing id/name on ${company}`,
        );
        continue;
      }

      let html: string | undefined;

      // Descriptions need a second call; budget them rather than skipping
      // the whole listing when the budget runs out.
      if (detailFetches < DETAIL_LIMIT) {
        detailFetches++;
        try {
          const detail = await http.getJson<SrDetail>(
            `${BASE}/${encodeURIComponent(company)}/postings/${encodeURIComponent(posting.id)}`,
            { signal: ctx.signal },
          );
          const sections = detail.jobAd?.sections;
          html =
            [
              sections?.jobDescription?.text,
              sections?.qualifications?.text,
              sections?.additionalInformation?.text,
            ]
              .filter(Boolean)
              .join("\n") || undefined;
        } catch (error) {
          warnings.push(
            `Could not fetch SmartRecruiters detail for ${posting.id}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }

      const loc = posting.location;
      const url = postingUrl(company, posting);

      jobs.push({
        externalId: posting.id,
        externalUrl: url,
        applicationUrl: url,
        title: posting.name.trim(),
        companyName:
          board.companyName ?? clean(posting.company?.name) ?? company,
        location: clean(
          [loc?.city, loc?.region, loc?.country].filter(Boolean).join(", "),
        ),
        city: clean(loc?.city),
        country: clean(loc?.country),
        workMode: loc?.remote === true ? "remote" : undefined,
        employmentType: clean(posting.typeOfEmployment?.label),
        department: clean(posting.department?.label ?? posting.function?.label),
        descriptionHtml: html,
        descriptionText: html ? htmlToText(html) : undefined,
        postedAt: toIsoDate(posting.releasedDate),
        raw: posting,
      });
    }

    if (detailFetches >= DETAIL_LIMIT && postings.length > DETAIL_LIMIT) {
      warnings.push(
        `Fetched descriptions for the first ${DETAIL_LIMIT} of ${postings.length} postings on ${company}`,
      );
    }

    return { jobs, warnings };
  },
};
