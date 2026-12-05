"use client";

import { useCallback, useMemo } from "react";
import useSWR from "swr";

import {
  fetcher,
  isUnauthenticated,
  mutateJson,
  type SavedResponse,
} from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";

/**
 * The signed-in user's bookmarked jobs, persisted in Postgres.
 *
 * Nothing is fetched while signed out, so a logged-out visitor sees an empty
 * shortlist rather than an error — the shortlist is not broken, it just
 * needs an account.
 *
 * Toggling is optimistic so the badge responds instantly, but a failed
 * request rolls the change back — the UI must never keep claiming something
 * that did not actually happen.
 */
const KEY = "/api/saved";

export function useSaved() {
  const { isSignedIn } = useAuth();

  const { data, error, isLoading, mutate } = useSWR<SavedResponse>(
    isSignedIn ? KEY : null,
    fetcher,
    {
      revalidateOnFocus: false,
      // Two cards saving in one view should not fire two identical reads.
      dedupingInterval: 2_000,
    },
  );

  // Stable identity, so the callbacks below are not rebuilt every render.
  const ids = useMemo(() => data?.ids ?? [], [data]);
  const items = useMemo(() => data?.items ?? [], [data]);

  const isSaved = useCallback((id: string) => ids.includes(id), [ids]);

  const toggleSaved = useCallback(
    async (opportunityId: string) => {
      const currentlySaved = ids.includes(opportunityId);

      const optimistic: SavedResponse = {
        items: currentlySaved
          ? (data?.items ?? []).filter((i) => i.id !== opportunityId)
          : (data?.items ?? []),
        ids: currentlySaved
          ? ids.filter((i) => i !== opportunityId)
          : [opportunityId, ...ids],
        total: currentlySaved
          ? Math.max(0, (data?.total ?? 1) - 1)
          : (data?.total ?? 0) + 1,
      };

      await mutate(
        async () => {
          if (currentlySaved) {
            await mutateJson(
              `${KEY}?opportunityId=${encodeURIComponent(opportunityId)}`,
              "DELETE",
            );
          } else {
            await mutateJson(KEY, "POST", { opportunityId });
          }
          // Re-read so the list reflects the server, including savedAt
          // timestamps the optimistic value could not know.
          return fetcher<SavedResponse>(KEY);
        },
        { optimisticData: optimistic, rollbackOnError: true, revalidate: false },
      );
    },
    [data, ids, mutate],
  );

  const clearSaved = useCallback(async () => {
    await mutate(
      async () => {
        await mutateJson(`${KEY}?all=true`, "DELETE");
        return fetcher<SavedResponse>(KEY);
      },
      {
        optimisticData: { items: [], ids: [], total: 0 },
        rollbackOnError: true,
        revalidate: false,
      },
    );
  }, [mutate]);

  return {
    saved: ids,
    items,
    count: data?.total ?? 0,
    isSaved,
    toggleSaved,
    clearSaved,
    isLoading: isSignedIn && isLoading,
    error: isUnauthenticated(error) ? undefined : (error as Error | undefined),
    refresh: () => mutate(),
  };
}
