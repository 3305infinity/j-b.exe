import { MemoryIngestionStore } from "@/server/ingestion/store/memory-store";
import type { IngestionStore } from "@/server/ingestion/store/types";

/**
 * Chooses the persistence backend.
 *
 * Defaults to the in-memory store so the engine runs — and its tests pass —
 * with no database. Set `INGESTION_STORE=prisma` with a `DATABASE_URL` to
 * persist to Postgres.
 *
 * The Prisma store is imported lazily so that nothing pulls `@prisma/client`
 * into a build that has no database configured.
 */
let cached: IngestionStore | null = null;

export async function createStore(): Promise<IngestionStore> {
  if (cached) return cached;

  const backend = process.env.INGESTION_STORE ?? "memory";

  if (backend === "prisma") {
    if (!process.env.DATABASE_URL) {
      throw new Error(
        "INGESTION_STORE=prisma requires DATABASE_URL. Set it, or unset INGESTION_STORE to use the in-memory store.",
      );
    }
    const { PrismaIngestionStore } = await import(
      "@/server/ingestion/store/prisma-store"
    );
    cached = new PrismaIngestionStore();
    return cached;
  }

  cached = new MemoryIngestionStore();
  return cached;
}

/** Test helper — drops the cached singleton. */
export function resetStore(): void {
  cached = null;
}

export { MemoryIngestionStore };
export type { IngestionStore };
