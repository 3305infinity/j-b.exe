import { MemoryCatalogRepository } from "@/server/catalog/memory-catalog";
import type { CatalogRepository } from "@/server/catalog/types";
import { createStore, MemoryIngestionStore } from "@/server/ingestion/store";
import {
  createIntelligenceStore,
  MemoryIntelligenceStore,
} from "@/server/intelligence/store";

/**
 * Resolves the catalog backend.
 *
 * Follows the same switch as the ingestion and intelligence stores, so all
 * three layers always agree on where the data lives. Mixing them — Postgres
 * ingestion with an in-memory catalog — is the exact failure this centralises
 * away.
 */
let cached: CatalogRepository | null = null;

export async function createCatalog(): Promise<CatalogRepository> {
  if (cached) return cached;

  if (process.env.INGESTION_STORE === "prisma") {
    if (!process.env.DATABASE_URL) {
      throw new Error(
        "INGESTION_STORE=prisma requires DATABASE_URL. Unset it to use in-memory stores.",
      );
    }
    const { PrismaCatalogRepository } = await import(
      "@/server/catalog/prisma-catalog"
    );
    cached = new PrismaCatalogRepository();
    return cached;
  }

  const ingestion = await createStore();
  const intelligence = await createIntelligenceStore();

  if (
    !(ingestion instanceof MemoryIngestionStore) ||
    !(intelligence instanceof MemoryIntelligenceStore)
  ) {
    throw new Error(
      "In-memory catalog requires in-memory ingestion and intelligence stores.",
    );
  }

  cached = new MemoryCatalogRepository(ingestion, intelligence);
  return cached;
}

export function resetCatalog(): void {
  cached = null;
}

export { MemoryCatalogRepository };
export type { CatalogRepository };
export type {
  CatalogJob,
  CatalogPage,
  CatalogQuery,
  CatalogStats,
} from "@/server/catalog/types";
