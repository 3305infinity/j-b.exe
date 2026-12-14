"use client";

import { useCallback } from "react";
import useSWR from "swr";

import { fetcher } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";

/**
 * In-app notifications, from the server.
 *
 * This replaced a browser-local list. The local version could never show
 * anything, because the only things that raise a notification — the alert
 * scan, the digest, the deadline sweep — run in a worker process with no
 * access to anyone's localStorage. It also meant "read" was per-browser, so
 * dismissing on a laptop left the same badge on a phone.
 */

const KEY = "/api/notifications";

export type NotificationKind =
  | "NEW_MATCH"
  | "DIGEST"
  | "SAVED_SEARCH"
  | "DEADLINE"
  | "APPLICATION_FOLLOWUP";

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string | null;
  read: boolean;
  createdAt: string;
  /** Channels this actually went out on. Empty for in-app only. */
  channels: string[];
}

interface NotificationsResponse {
  items: AppNotification[];
  unreadCount: number;
  total: number;
}

export function useNotifications() {
  const { isSignedIn } = useAuth();

  const { data, error, isLoading, mutate } = useSWR<NotificationsResponse>(
    isSignedIn ? KEY : null,
    fetcher,
    {
      revalidateOnFocus: true,
      // The worker raises these on its own schedule, so the page polls.
      refreshInterval: 60_000,
    },
  );

  const notifications = data?.items ?? [];
  const unreadCount = data?.unreadCount ?? 0;

  const patch = useCallback(
    async (body: Record<string, unknown>) => {
      await fetch(KEY, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      await mutate();
    },
    [mutate],
  );

  const markRead = useCallback(
    async (id: string) => {
      // Optimistic: marking read never removes information, so a failed
      // write costs the user nothing worse than a badge that reappears.
      await mutate(
        (current) =>
          current && {
            ...current,
            items: current.items.map((n) =>
              n.id === id ? { ...n, read: true } : n,
            ),
            unreadCount: Math.max(0, current.unreadCount - 1),
          },
        { revalidate: false },
      );
      await patch({ ids: [id] });
    },
    [mutate, patch],
  );

  const markAllRead = useCallback(() => patch({ all: true }), [patch]);

  const clearNotifications = useCallback(async () => {
    await fetch(`${KEY}?all=1`, { method: "DELETE" });
    await mutate();
  }, [mutate]);

  const dismiss = useCallback(
    async (id: string) => {
      await fetch(`${KEY}?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await mutate();
    },
    [mutate],
  );

  return {
    notifications,
    unreadCount,
    markRead,
    markAllRead,
    dismiss,
    clearNotifications,
    isLoading,
    error,
    refresh: mutate,
  };
}
