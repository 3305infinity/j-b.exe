"use client";

import { useCallback, useMemo } from "react";
import useSWR from "swr";

import {
  fetcher,
  isUnauthenticated,
  mutateJson,
  type ApplicationsResponse,
  type TrackedApplication,
  type TrackerStage,
} from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";
import { STAGE_VALUES } from "@/lib/taxonomy";

/**
 * The signed-in user's application tracker, persisted in Postgres.
 *
 * Not fetched while signed out: an empty board and a failed board look
 * different, and a visitor without an account has the former.
 *
 * Nothing is added here implicitly. In particular, opening an employer's
 * application page does NOT create a row: pressing "apply" is not the same
 * as having applied, and a board that records intentions as facts is worse
 * than no board at all.
 */
const KEY = "/api/applications";

export function useApplications() {
  const { isSignedIn } = useAuth();

  const { data, error, isLoading, mutate } = useSWR<ApplicationsResponse>(
    isSignedIn ? KEY : null,
    fetcher,
    { revalidateOnFocus: false, dedupingInterval: 2_000 },
  );

  // Stable identity, so the callbacks below are not rebuilt every render.
  const applications = useMemo(() => data?.items ?? [], [data]);

  /** Adds a job to the board at an explicit stage. */
  const track = useCallback(
    async (opportunityId: string, stage: TrackerStage = "interested") => {
      const result = await mutateJson<{
        id: string;
        alreadyTracked: boolean;
      }>(KEY, "POST", { opportunityId, stage });
      await mutate();
      return result;
    },
    [mutate],
  );

  const patch = useCallback(
    async (id: string, changes: Partial<TrackedApplication>) => {
      const optimistic: ApplicationsResponse = {
        items: applications.map((a) =>
          a.id === id ? { ...a, ...changes } : a,
        ),
        total: data?.total ?? applications.length,
      };

      await mutate(
        async () => {
          await mutateJson(`${KEY}/${id}`, "PATCH", changes);
          return fetcher<ApplicationsResponse>(KEY);
        },
        { optimisticData: optimistic, rollbackOnError: true, revalidate: false },
      );
    },
    [applications, data, mutate],
  );

  const setStage = useCallback(
    (id: string, stage: TrackerStage) => patch(id, { stage }),
    [patch],
  );

  /** Moves a card one column, clamped at the ends. */
  const moveStage = useCallback(
    (id: string, direction: 1 | -1) => {
      const current = applications.find((a) => a.id === id);
      if (!current) return Promise.resolve();

      const index = STAGE_VALUES.indexOf(current.stage);
      const next = index + direction;
      if (next < 0 || next >= STAGE_VALUES.length) return Promise.resolve();

      return patch(id, { stage: STAGE_VALUES[next] as TrackerStage });
    },
    [applications, patch],
  );

  const setNote = useCallback(
    (id: string, note: string) => patch(id, { note }),
    [patch],
  );

  const setLink = useCallback(
    (id: string, link: string | null) => patch(id, { link }),
    [patch],
  );

  const setAppliedAt = useCallback(
    (id: string, appliedAt: string | null) => patch(id, { appliedAt }),
    [patch],
  );

  const remove = useCallback(
    async (id: string) => {
      const optimistic: ApplicationsResponse = {
        items: applications.filter((a) => a.id !== id),
        total: Math.max(0, (data?.total ?? 1) - 1),
      };

      await mutate(
        async () => {
          await mutateJson(`${KEY}/${id}`, "DELETE");
          return fetcher<ApplicationsResponse>(KEY);
        },
        { optimisticData: optimistic, rollbackOnError: true, revalidate: false },
      );
    },
    [applications, data, mutate],
  );

  /** Empties the board. Destructive — callers must confirm first. */
  const clearBoard = useCallback(async () => {
    await mutate(
      async () => {
        await mutateJson(`${KEY}?all=true`, "DELETE");
        return fetcher<ApplicationsResponse>(KEY);
      },
      {
        optimisticData: { items: [], total: 0 },
        rollbackOnError: true,
        revalidate: false,
      },
    );
  }, [mutate]);

  const byOpportunity = useCallback(
    (opportunityId: string) =>
      applications.find((a) => a.opportunityId === opportunityId),
    [applications],
  );

  const countByStage = useCallback(
    (stage: TrackerStage) =>
      applications.filter((a) => a.stage === stage).length,
    [applications],
  );

  return {
    applications,
    track,
    setStage,
    moveStage,
    setNote,
    setLink,
    setAppliedAt,
    remove,
    clearBoard,
    byOpportunity,
    countByStage,
    isLoading: isSignedIn && isLoading,
    error: isUnauthenticated(error) ? undefined : (error as Error | undefined),
    refresh: () => mutate(),
  };
}
