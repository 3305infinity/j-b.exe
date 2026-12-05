import { MemoryIntelligenceStore } from "@/server/intelligence/store/memory-store";
import type { IntelligenceStore } from "@/server/intelligence/store/types";

/**
 * Chooses the intelligence backend, mirroring the ingestion store's design.
 *
 * Defaults to in-memory so extraction runs — and its tests pass — with no
 * database. `INGESTION_STORE=prisma` plus DATABASE_URL switches both layers
 * together, since they share the same Opportunity rows.
 */
let cached: IntelligenceStore | null = null;

export async function createIntelligenceStore(): Promise<IntelligenceStore> {
  if (cached) return cached;

  if (process.env.INGESTION_STORE === "prisma") {
    if (!process.env.DATABASE_URL) {
      throw new Error(
        "INGESTION_STORE=prisma requires DATABASE_URL. Unset it to use the in-memory store.",
      );
    }
    const { PrismaIntelligenceStore } = await import(
      "@/server/intelligence/store/prisma-store"
    );
    cached = new PrismaIntelligenceStore();
    return cached;
  }

  cached = new MemoryIntelligenceStore();
  return cached;
}

export function resetIntelligenceStore(): void {
  cached = null;
}

export { MemoryIntelligenceStore };
export type { IntelligenceStore };
