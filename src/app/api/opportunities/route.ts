import { toCard } from "@/server/catalog/card";
import { exploreFacets, searchExplore } from "@/server/catalog/explore";
import { parseExploreFilters } from "@/server/catalog/query";
import { publicJson } from "@/server/http/cache";

export const dynamic = "force-dynamic";

/**
 * The product's job search. Server-side filtered and paginated.
 *
 *   ?q=engineer&type=INTERNSHIP&mode=REMOTE&loc=Bengaluru
 *   ?skills=react,typescript&batch=2027&degree=B.Tech
 *   ?minStipend=40000&closing=14&posted=7&noexp=1
 *   ?limit=20&offset=0&sort=recent
 *
 * Reads the same rows ingestion writes, so anything ingested is visible here
 * with no sync step.
 */

export async function GET(request: Request) {
  const url = new URL(request.url);
  const filters = parseExploreFilters(url.searchParams);

  try {
    const page = await searchExplore(filters);

    const body: Record<string, unknown> = {
      pagination: {
        limit: page.limit,
        offset: page.offset,
        total: page.total,
        hasMore: page.hasMore,
        /*
         * `total` is the best-ranked slice, not every match, when this is
         * set. The UI has to say so — a capped number presented as a total
         * tells the reader their search was exhaustive when it was not.
         */
        searchTruncated: page.searchTruncated ?? false,
      },
      items: page.items.map(toCard),
    };

    // Facets are expensive; only computed when asked for.
    if (url.searchParams.get("facets") === "true") {
      body.facets = await exploreFacets();
    }

    /*
     * Cacheable: every field in `toCard` is catalogue data, none of it
     * reads a session, and this handler never looks at a cookie. The
     * cache key is the whole URL, so each filter and page is its own
     * entry and pagination keeps working.
     */
    return publicJson(body);
  } catch (error) {
    // Never fall back to mock data — say the request failed. `publicJson`
    // sends no-store on a non-2xx, so a transient failure is not cached.
    return publicJson(
      {
        error: "Search failed",
        detail: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
