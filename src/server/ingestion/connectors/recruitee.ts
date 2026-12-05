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
 * Recruitee careers-site API.
 *
 * GET https://{subdomain}.recruitee.com/api/offers/
 *
 * Verified against a live board. Recruitee returns drafts and closed roles
 * alongside published ones, so `status` must be filtered — otherwise the
 * pipeline would ingest jobs nobody can apply to.
 */

interface RecruiteeOffer {
  id: number;
  slug: string;
  title: string;
  status?: string;
  department?: string;
  city?: string;
  country?: string;
  location?: string;
  careers_url: string;
  careers_apply_url?: string;
  published_at?: string;
  created_at?: string;
  employment_type_code?: string;
  remote?: boolean;
  description?: string;
  requirements?: string;
  tags?: string[];
}

interface RecruiteeResponse {
  offers?: RecruiteeOffer[];
}

function boardUrl(subdomain: string): string {
  return `https://${encodeURIComponent(subdomain)}.recruitee.com/api/offers/`;
}

export const recruiteeConnector: JobConnector = {
  meta: SOURCE_META.recruitee,

  validateBoard(boardIdentifier) {
    if (!slugLike(boardIdentifier)) {
      return {
        ok: false,
        reason:
          "Recruitee boards are a careers subdomain, e.g. the 'jobtome' in jobtome.recruitee.com",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier: string, http: HttpClient) {
    try {
      const data = await http.getJson<RecruiteeResponse>(
        boardUrl(boardIdentifier),
      );
      const published = (data.offers ?? []).filter(
        (o) => (o.status ?? "published") === "published",
      );
      return { ok: true, jobCount: published.length };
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

    const data = await http.getJson<RecruiteeResponse>(
      boardUrl(board.boardIdentifier),
      { signal: ctx.signal },
    );

    const all = data.offers ?? [];
    // Only published offers are applyable.
    const published = all.filter(
      (o) => (o.status ?? "published") === "published",
    );

    if (all.length !== published.length) {
      warnings.push(
        `Skipped ${all.length - published.length} unpublished Recruitee offers on ${board.boardIdentifier}`,
      );
    }

    logger.debug("recruitee fetched", {
      board: board.boardIdentifier,
      total: all.length,
      published: published.length,
    });

    const jobs: RawJob[] = [];

    for (const offer of published.slice(0, limit)) {
      if (!offer.id || !offer.title || !offer.careers_url) {
        warnings.push(
          `Skipped a Recruitee offer missing id/title/careers_url on ${board.boardIdentifier}`,
        );
        continue;
      }

      const html =
        [offer.description, offer.requirements].filter(Boolean).join("\n") ||
        undefined;

      jobs.push({
        externalId: String(offer.id),
        externalUrl: offer.careers_url,
        applicationUrl: offer.careers_apply_url ?? offer.careers_url,
        title: offer.title.trim(),
        companyName: board.companyName ?? board.boardIdentifier,
        location:
          clean(offer.location) ??
          clean([offer.city, offer.country].filter(Boolean).join(", ")),
        city: clean(offer.city),
        country: clean(offer.country),
        workMode: offer.remote === true ? "remote" : undefined,
        employmentType: clean(offer.employment_type_code),
        department: clean(offer.department),
        descriptionHtml: html,
        descriptionText: html ? htmlToText(html) : undefined,
        postedAt: toIsoDate(offer.published_at ?? offer.created_at),
        skills: offer.tags?.filter(Boolean),
        raw: offer,
      });
    }

    if (published.length > limit) {
      warnings.push(
        `Board ${board.boardIdentifier} returned ${published.length} published offers; capped at ${limit}`,
      );
    }

    return { jobs, warnings };
  },
};
