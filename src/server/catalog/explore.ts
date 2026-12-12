import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";

import { getPrisma } from "@/server/db";
import { PrismaCatalogRepository } from "@/server/catalog/prisma-catalog";
import type { CatalogPage } from "@/server/catalog/types";
import { LOCATION_SCOPES } from "@/lib/explore-filters";
import type { ExploreFilters } from "@/server/catalog/query";
import { searchIds } from "@/server/catalog/search";
import { VISIBLE, buildWhere } from "@/server/catalog/where";

export { buildWhere } from "@/server/catalog/where";

/**
 * Server-side Explore search.
 *
 * Every filter is applied in SQL, so the browser never downloads the catalog
 * to filter it locally. The clause itself lives in `./where`, which is where
 * the "unknown is not a match" rule is written down and tested.
 */

/**
 * How many rows the default view scans to interleave companies.
 *
 * One cheap id+company read. Past this the tail reverts to plain recency.
 */
const DIVERSIFY_SCAN_LIMIT = 2000;

export async function searchExplore(
  filters: ExploreFilters,
  client?: PrismaClient,
): Promise<CatalogPage> {
  const db = client ?? getPrisma();
  const catalog = new PrismaCatalogRepository(db);

  // Full-text search resolves to ids first, so every other filter stays in
  // the one `where` clause rather than being duplicated into raw SQL.
  const matches = filters.q ? await searchIds(db, filters.q) : null;

  const where = buildWhere(filters, matches?.ids ?? null);
  const limit = filters.limit ?? 20;
  const offset = filters.offset ?? 0;

  /**
   * With a query, relevance wins — by default, and now by request.
   *
   * `sort=relevance` is accepted explicitly so the option can appear in
   * the sort control and be returned to after sorting by deadline. It
   * still requires a query: ranking against nothing is not a thing, so
   * without `matches` this falls through to the ordinary orderings
   * rather than producing an arbitrary one.
   *
   * Prisma cannot order by `ts_rank`, so those rows are fetched unordered
   * and re-sorted in memory against the ranks the search already returned
   * — ranks computed over the whole matching set in SQL, not over the
   * page. That is bounded by SEARCH_ID_LIMIT, so it stays cheap.
   */
  const rankSorted =
    Boolean(matches) &&
    (!filters.sort || filters.sort === "relevance");

  /**
   * The default, unfiltered view interleaves companies.
   *
   * Ordering purely by `lastSeenAt` hands the entire first page to whichever
   * board synced most recently. With one 626-job board in the catalog, page
   * one was 50/50 that company — the same single-employer wall the catalog
   * had when it was Vercel-only, just with a different name on it.
   *
   * So the unsorted, unfiltered view takes each company's newest listing
   * first, then each company's second, and so on. Freshness still decides
   * the order *within* a company; it just no longer decides the whole page.
   *
   * This applies to recency browsing too, not only to the bare default.
   * Every Discover shelf asks for `sort=recent`, and that used to opt out
   * of interleaving — so all eight cards on "Recently added" came back as
   * one employer, which is exactly the wall this was written to prevent.
   * Asking for the newest listings is not the same as asking for one
   * company's newest listings.
   *
   * A deadline or title sort is left alone: those are explicit orderings
   * where the user is asking for a specific sequence, and reshuffling
   * them would be wrong. A keyword search is left alone for the same
   * reason — relevance decides.
   */
  const diversify =
    !matches && (filters.sort === undefined || filters.sort === "recent");

  /**
   * Recency means the date the employer posted, not the date we synced.
   *
   * `lastSeenAt` is when a listing was last present in a feed, which moves
   * every time ingestion runs. Ordering by it made "Recently added" a
   * ranking of whichever board happened to sync last — 7,503 of 7,772
   * active listings have a posting date that differs from their sync
   * date, so for almost the whole catalog these were different questions
   * with the same answer shown.
   *
   * Listings with no stated posting date sort last rather than first: an
   * absent date is not evidence of freshness.
   */
  const RECENT_ORDER: Prisma.OpportunityOrderByWithRelationInput[] = [
    { postedAt: { sort: "desc", nulls: "last" } },
    { lastSeenAt: "desc" },
  ];

  const orderBy:
    | Prisma.OpportunityOrderByWithRelationInput
    | Prisma.OpportunityOrderByWithRelationInput[]
    | undefined = rankSorted
    ? undefined
    : filters.sort === "deadline"
      ? { deadline: "asc" }
      : filters.sort === "title"
        ? { title: "asc" }
        : RECENT_ORDER;

  if (rankSorted && matches) {
    // Narrow to the page in rank order, then load only those rows.
    const [allIds, total] = await Promise.all([
      db.opportunity.findMany({ where, select: { id: true } }),
      db.opportunity.count({ where }),
    ]);

    const surviving = new Set(allIds.map((r) => r.id));
    const ordered = matches.ids.filter((id) => surviving.has(id));
    const pageIds = ordered.slice(offset, offset + limit);
    // Loaded in one go, in rank order — see `getManyByIds`.
    const items = await catalog.getManyByIds(pageIds);

    return {
      items,
      total,
      limit,
      offset,
      hasMore: offset + items.length < total,
      searchTruncated: matches?.truncated ?? false,
    };
  }

  if (diversify) {
    /**
     * Interleave by company.
     *
     * Reads id + company for the matching set and round-robins in memory.
     * Bounded by DIVERSIFY_SCAN_LIMIT; past that the tail falls back to
     * plain recency, which is the right trade — nobody paging that deep is
     * being harmed by a single employer dominating.
     */
    const [candidates, total] = await Promise.all([
      db.opportunity.findMany({
        where,
        orderBy: RECENT_ORDER,
        take: DIVERSIFY_SCAN_LIMIT,
        select: { id: true, companyId: true },
      }),
      db.opportunity.count({ where }),
    ]);

    const byCompany = new Map<string, string[]>();
    for (const row of candidates) {
      const list = byCompany.get(row.companyId);
      if (list) list.push(row.id);
      else byCompany.set(row.companyId, [row.id]);
    }

    // Round-robin: every company's newest, then every company's second.
    const interleaved: string[] = [];
    const queues = [...byCompany.values()];
    for (let depth = 0; interleaved.length < candidates.length; depth++) {
      for (const queue of queues) {
        if (depth < queue.length) interleaved.push(queue[depth]);
      }
    }

    const pageIds = interleaved.slice(offset, offset + limit);
    // One load for the page, keeping the interleaved order.
    const items = await catalog.getManyByIds(pageIds);

    return {
      items,
      total,
      limit,
      offset,
      hasMore: offset + items.length < total,
      // This branch only runs when there was no search at all — `diversify`
      // requires it — so there is nothing to have truncated.
      searchTruncated: false,
    };
  }

  const [rows, total] = await Promise.all([
    db.opportunity.findMany({
      where,
      orderBy,
      skip: offset,
      take: limit,
      select: { id: true },
    }),
    db.opportunity.count({ where }),
  ]);

  const items = await catalog.getManyByIds(rows.map((row) => row.id));

  return {
    items,
    total,
    limit,
    offset,
    hasMore: offset + items.length < total,
    searchTruncated: matches?.truncated ?? false,
  };
}

/** Distinct values for the filter UI, counted from what is actually there. */
export async function exploreFacets(client?: PrismaClient) {
  const db = client ?? getPrisma();

  const [
    types,
    modes,
    companies,
    locations,
    sources,
    experience,
    countries,
    scopes,
  ] = await Promise.all([
      db.opportunity.groupBy({
        by: ["type"],
        where: { lifecycle: { in: VISIBLE as never } },
        _count: true,
      }),
      db.opportunity.groupBy({
        by: ["mode"],
        where: { lifecycle: { in: VISIBLE as never } },
        _count: true,
      }),
      db.company.findMany({
        select: { slug: true, name: true, _count: { select: { opportunities: true } } },
        orderBy: { name: "asc" },
        take: 300,
      }),
      db.opportunity.findMany({
        where: { lifecycle: { in: VISIBLE as never }, location: { not: null } },
        select: { location: true },
        distinct: ["location"],
        orderBy: { location: "asc" },
        take: 300,
      }),
      db.opportunitySource.groupBy({ by: ["sourceId"], _count: true }),
      db.opportunity.groupBy({
        by: ["experienceLevel"],
        where: { lifecycle: { in: VISIBLE as never } },
        _count: true,
      }),
      // Real counts per country, so the India filter can show how many
      // listings it will actually return before it is applied.
      db.opportunity.groupBy({
        by: ["country"],
        where: { lifecycle: { in: VISIBLE as never }, country: { not: null } },
        _count: true,
      }),
      /**
       * Real counts behind each scope option, run through the same clause
       * the filter will use.
       *
       * Counted rather than derived from the country facet, because
       * "Remote — open to India" is not a country bucket: it is a mode plus
       * stated-India evidence, and no groupBy can answer it. Showing a
       * number we computed a different way than we filter would be a
       * number that does not match what the user then sees.
       */
      Promise.all(
        LOCATION_SCOPES.filter((s) => s !== "all").map(async (scope) => ({
          value: scope,
          count: await db.opportunity.count({ where: buildWhere({ scope }) }),
        })),
      ),
    ]);

  const count = (row: { _count: unknown }) => row._count as unknown as number;

  return {
    types: types.map((t) => ({ value: t.type, count: count(t) })),
    modes: modes.map((m) => ({ value: m.mode, count: count(m) })),
    experienceLevels: experience.map((e) => ({
      value: e.experienceLevel,
      count: count(e),
    })),
    companies: companies
      .filter((c) => c._count.opportunities > 0)
      .map((c) => ({ slug: c.slug, name: c.name, count: c._count.opportunities })),
    locations: locations.map((l) => l.location!).filter(Boolean),
    countries: countries
      .filter((c) => c.country)
      .map((c) => ({ value: c.country!, count: count(c) }))
      .sort((a, b) => b.count - a.count),
    sources: sources.map((s) => ({ value: s.sourceId, count: count(s) })),
    scopes,
  };
}
