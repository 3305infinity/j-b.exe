import { NextResponse } from "next/server";

import { toCard } from "@/server/catalog/card";
import { exploreFacets, searchExplore } from "@/server/catalog/explore";
import { parseExploreFilters } from "@/server/catalog/query";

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

    return NextResponse.json(body);
  } catch (error) {
    // Never fall back to mock data — say the request failed.
    return NextResponse.json(
      {
        error: "Search failed",
        detail: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
