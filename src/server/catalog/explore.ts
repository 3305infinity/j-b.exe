import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";

import { getPrisma } from "@/server/db";
import { PrismaCatalogRepository } from "@/server/catalog/prisma-catalog";
import type { CatalogJob, CatalogPage } from "@/server/catalog/types";
import type { ExploreFilters } from "@/server/catalog/query";
import { VISIBLE, buildWhere } from "@/server/catalog/where";

export { buildWhere } from "@/server/catalog/where";

/**
 * Server-side Explore search.
 *
 * Every filter is applied in SQL, so the browser never downloads the catalog
 * to filter it locally. The clause itself lives in `./where`, which is where
 * the "unknown is not a match" rule is written down and tested.
 */

export async function searchExplore(
  filters: ExploreFilters,
  client?: PrismaClient,
): Promise<CatalogPage> {
  const db = client ?? getPrisma();
  const catalog = new PrismaCatalogRepository(db);

  const where = buildWhere(filters);
  const limit = filters.limit ?? 20;
  const offset = filters.offset ?? 0;

  const orderBy: Prisma.OpportunityOrderByWithRelationInput =
    filters.sort === "deadline"
      ? { deadline: "asc" }
      : filters.sort === "title"
        ? { title: "asc" }
        : { lastSeenAt: "desc" };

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

  const items: CatalogJob[] = [];
  for (const row of rows) {
    const job = await catalog.getById(row.id);
    if (job) items.push(job);
  }

  return {
    items,
    total,
    limit,
    offset,
    hasMore: offset + items.length < total,
  };
}

/** Distinct values for the filter UI, counted from what is actually there. */
export async function exploreFacets(client?: PrismaClient) {
  const db = client ?? getPrisma();

  const [types, modes, companies, locations, sources, experience] =
    await Promise.all([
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
    sources: sources.map((s) => ({ value: s.sourceId, count: count(s) })),
  };
}
