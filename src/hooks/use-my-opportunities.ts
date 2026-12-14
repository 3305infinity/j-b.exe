"use client";

import { useCallback } from "react";
import useSWR from "swr";

import { fetcher } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";
import type { JobCard } from "@/lib/api";

/**
 * My Opportunities.
 *
 * One list, server-ranked. The bucket on each item is the *only* place it
 * appears — see `server/recommendations/my-opportunities` for why this is a
 * list with labels rather than a page of rails.
 */

const KEY = "/api/me/opportunities";

export type Bucket =
  | "APPLIED"
  | "SAVED"
  | "CLOSING_SOON"
  | "NEW_MATCH"
  | "BEST_MATCH"
  | "RECENTLY_VIEWED";

export interface MyOpportunityItem extends JobCard {
  bucket: Bucket;
  bucketLabel: string;
  reasons: string[];
  match: {
    verdict:
      | "ELIGIBLE"
      | "PROBABLY_ELIGIBLE"
      | "INELIGIBLE"
      | "INSUFFICIENT_INFO";
    summary: string;
    blockers: string[];
    unknowns: string[];
    missingProfileFields: string[];
  } | null;
  stage: string | null;
  saved: boolean;
  viewedAt: string | null;
  isNew: boolean;
}

export interface MyOpportunitiesResponse {
  items: MyOpportunityItem[];
  total: number;
  counts: Record<Bucket, number>;
  buckets: { id: Bucket; label: string; because: string; count: number }[];
  excluded: { id: string; title: string; because: string }[];
  dismissedCount: number;
  profileIsEmpty: boolean;
}

export type FeedbackAction =
  | "view"
  | "save"
  | "unsave"
  | "interested"
  | "applied"
  | "dismiss"
  | "undismiss";

export function useMyOpportunities() {
  const { isSignedIn } = useAuth();

  const { data, error, isLoading, mutate } = useSWR<MyOpportunitiesResponse>(
    isSignedIn ? KEY : null,
    fetcher,
    { revalidateOnFocus: false, dedupingInterval: 5_000 },
  );

  /**
   * Records a decision about one listing.
   *
   * Deliberately not optimistic. Every action here *removes or moves* a
   * card, and guessing where it lands means the list reshuffles twice —
   * once on the guess, once on the truth. A dismissal that silently failed
   * would also leave the user believing they will not see it again.
   */
  const act = useCallback(
    async (
      opportunityId: string,
      action: FeedbackAction,
      reason?: string,
    ) => {
      const response = await fetch(
        `/api/opportunities/${opportunityId}/feedback`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, reason }),
        },
      );

      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(body.error ?? "Could not save that.");
      }

      // A view does not change the list, so it does not force a refetch.
      if (action !== "view") await mutate();
    },
    [mutate],
  );

  return {
    items: data?.items ?? [],
    buckets: data?.buckets ?? [],
    counts: data?.counts,
    excluded: data?.excluded ?? [],
    dismissedCount: data?.dismissedCount ?? 0,
    profileIsEmpty: data?.profileIsEmpty ?? false,
    total: data?.total ?? 0,
    act,
    isLoading,
    error,
    refresh: mutate,
  };
}

/**
 * Records that a listing was opened.
 *
 * Fire-and-forget on purpose: a failed view write is not worth an error
 * toast, and it must never block the page the user came to read.
 */
export function useRecordView() {
  const { isSignedIn } = useAuth();

  return useCallback(
    (opportunityId: string) => {
      if (!isSignedIn) return;
      void fetch(`/api/opportunities/${opportunityId}/feedback`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "view" }),
      }).catch(() => {});
    },
    [isSignedIn],
  );
}
