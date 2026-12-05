"use client";

import { useCallback } from "react";

import { createPersistentStore, useStore } from "@/hooks/create-store";
import { STAGE_VALUES } from "@/lib/taxonomy";
import type { Application, ApplicationStage } from "@/lib/types";

/**
 * The application tracker's state.
 *
 * Starts empty — there is no seeded sample board. Entries appear only when
 * the user saves or applies to a real listing. Persisted to localStorage.
 */
const store = createPersistentStore<Application[]>(
  "noddy-applications",
  [],
  (v) => Array.isArray(v),
);

export function useApplications() {
  const applications = useStore(store);

  /** Adds an opportunity to the board, or leaves the existing entry alone. */
  const track = useCallback(
    (opportunityId: string, stage: ApplicationStage = "interested") => {
      store.set((prev) => {
        if (prev.some((a) => a.opportunityId === opportunityId)) return prev;
        return [
          {
            id: `app-${opportunityId}`,
            opportunityId,
            stage,
            note: "",
            updatedAt: new Date().toISOString(),
          },
          ...prev,
        ];
      });
    },
    [],
  );

  const setStage = useCallback((id: string, stage: ApplicationStage) => {
    store.set((prev) =>
      prev.map((a) =>
        a.id === id
          ? { ...a, stage, updatedAt: new Date().toISOString() }
          : a,
      ),
    );
  }, []);

  /** Moves a card one column left or right, clamped at the ends. */
  const moveStage = useCallback((id: string, direction: 1 | -1) => {
    store.set((prev) =>
      prev.map((a) => {
        if (a.id !== id) return a;
        const next = STAGE_VALUES.indexOf(a.stage) + direction;
        if (next < 0 || next >= STAGE_VALUES.length) return a;
        return {
          ...a,
          stage: STAGE_VALUES[next],
          updatedAt: new Date().toISOString(),
        };
      }),
    );
  }, []);

  const setNote = useCallback((id: string, note: string) => {
    store.set((prev) => prev.map((a) => (a.id === id ? { ...a, note } : a)));
  }, []);

  const remove = useCallback((id: string) => {
    store.set((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const clearBoard = useCallback(() => store.reset(), []);

  const byOpportunity = useCallback(
    (opportunityId: string) =>
      applications.find((a) => a.opportunityId === opportunityId),
    [applications],
  );

  const countByStage = useCallback(
    (stage: ApplicationStage) =>
      applications.filter((a) => a.stage === stage).length,
    [applications],
  );

  return {
    applications,
    track,
    setStage,
    moveStage,
    setNote,
    remove,
    clearBoard,
    byOpportunity,
    countByStage,
  };
}
