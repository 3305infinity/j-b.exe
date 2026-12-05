"use client";

import { useCallback } from "react";

import { createPersistentStore, useStore } from "@/hooks/create-store";

/**
 * Bookmarked opportunity ids. Persisted to localStorage only — there is no
 * backend in this build and nothing is submitted anywhere.
 */
const store = createPersistentStore<string[]>("noddy-saved", [], (v) =>
  Array.isArray(v),
);

export function useSaved() {
  const saved = useStore(store);

  const toggleSaved = useCallback((id: string) => {
    store.set((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev],
    );
  }, []);

  const isSaved = useCallback((id: string) => saved.includes(id), [saved]);

  const clearSaved = useCallback(() => store.reset(), []);

  return { saved, isSaved, toggleSaved, clearSaved, count: saved.length };
}
