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
    const store = new PrismaIntelligenceStore();

    /**
     * Seed the skill taxonomy before the store is ever used.
     *
     * Persisting an extracted skill requires a matching row in `Skill` —
     * the save filters out anything unknown rather than failing. With the
     * table never seeded that filter removed *everything*: 2257 listings
     * had their skills extracted correctly and then silently discarded, so
     * every card showed no skills and the skill filter matched nothing.
     *
     * `seedSkills` was only ever called by the verification suites, which
     * is why it worked in tests and nowhere else — the same trap the source
     * registry fell into. Doing it here means any process that extracts
     * cannot forget. It is an idempotent upsert, and runs once per process.
     */
    await store.seedSkills();

    cached = store;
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
