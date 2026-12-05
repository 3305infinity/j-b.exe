import { sourceLabels } from "@/lib/sources/catalog";
import {
  applyFilters,
  sortOpportunities,
  type Filters,
  type SortKey,
} from "@/lib/filters";
import type { Opportunity } from "@/lib/types";

/**
 * The single place the UI reads opportunity data from.
 *
 * THE CATALOG IS CURRENTLY EMPTY. The demo dataset has been removed; no
 * scrapers are connected yet, so every read returns nothing and the UI shows
 * its empty states. This is the honest state of the product: it has no
 * listings rather than invented ones.
 *
 * To fill it:
 *   1. Implement an adapter in `src/lib/sources/adapters/` and register it
 *      in `src/lib/sources/index.ts`
 *   2. Run ingestion (src/server/queue.ts) to fetch -> normalise -> persist
 *   3. Replace the in-memory `store` below with Prisma queries against
 *      `prisma/schema.prisma`
 *
 * Step 3 is the only change any component will notice, and only because these
 * functions would become async.
 */

/** In-memory catalog. Replaced by Postgres once ingestion is live. */
let store: Opportunity[] = [];
let byId = new Map<string, Opportunity>();

/** Used by ingestion runs and by tests to load a catalog. */
export function setCatalog(opportunities: Opportunity[]): void {
  store = opportunities;
  byId = new Map(opportunities.map((o) => [o.id, o]));
}

/** Merges new listings in, replacing any with a matching id. */
export function upsertOpportunities(opportunities: Opportunity[]): number {
  for (const o of opportunities) byId.set(o.id, o);
  store = [...byId.values()];
  return store.length;
}

export function clearCatalog(): void {
  setCatalog([]);
}

export function isCatalogEmpty(): boolean {
  return store.length === 0;
}

export function getAllOpportunities(): Opportunity[] {
  return store;
}

export function getOpportunity(id: string): Opportunity | undefined {
  return byId.get(id);
}

export function getOpportunities(ids: string[]): Opportunity[] {
  return ids
    .map((id) => byId.get(id))
    .filter((o): o is Opportunity => Boolean(o));
}

export function searchOpportunities(
  filters: Filters,
  sort: SortKey = "relevance",
): Opportunity[] {
  return sortOpportunities(applyFilters(store, filters), sort);
}

/** Same type or overlapping skills, excluding the listing itself. */
export function getSimilar(o: Opportunity, limit = 3): Opportunity[] {
  return store
    .filter((other) => other.id !== o.id)
    .map((other) => {
      const sharedSkills = other.skills.filter((s) =>
        o.skills.includes(s),
      ).length;
      const score =
        sharedSkills * 2 +
        (other.type === o.type ? 3 : 0) +
        (other.roleCategory === o.roleCategory ? 2 : 0) +
        (other.company === o.company ? 1 : 0);
      return { other, score };
    })
    .filter((x) => x.score > 0)
    .sort(
      (a, b) => b.score - a.score || a.other.postedDaysAgo - b.other.postedDaysAgo,
    )
    .slice(0, limit)
    .map((x) => x.other);
}

export function getTrending(limit = 6): Opportunity[] {
  return store
    .filter((o) => o.trending)
    .sort((a, b) => a.postedDaysAgo - b.postedDaysAgo)
    .slice(0, limit);
}

export function getClosingSoon(limit = 5): Opportunity[] {
  return [...store]
    .sort((a, b) => a.deadlineInDays - b.deadlineInDays)
    .slice(0, limit);
}

export function getRecentlyPosted(limit = 6): Opportunity[] {
  return [...store]
    .sort((a, b) => a.postedDaysAgo - b.postedDaysAgo)
    .slice(0, limit);
}

/** Distinct company names, for the company filter's datalist. */
export function getCompanies(): string[] {
  return Array.from(new Set(store.map((o) => o.company))).sort();
}

/** Distinct locations, for the location filter's datalist. */
export function getLocations(): string[] {
  return Array.from(new Set(store.map((o) => o.location))).sort();
}

/** Sources actually present in the catalog, falling back to the registry. */
export function getSources(): string[] {
  const present = Array.from(new Set(store.map((o) => o.source))).sort();
  return present.length > 0 ? present : sourceLabels();
}

export function countByType(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const o of store) counts[o.type] = (counts[o.type] ?? 0) + 1;
  return counts;
}
