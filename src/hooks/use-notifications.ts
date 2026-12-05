"use client";

import { useCallback } from "react";

import { createPersistentStore, useStore } from "@/hooks/create-store";
import type { AppNotification } from "@/lib/types";

/**
 * In-app notifications.
 *
 * Starts empty — no sample notifications. Real entries will be produced by
 * the deadline-reminder and match-recompute jobs (see src/server/queue.ts)
 * once ingestion is live; `push` is the insertion point.
 */
const store = createPersistentStore<AppNotification[]>(
  "jbfinder-notifications",
  [],
  (v) => Array.isArray(v),
);

const readStore = createPersistentStore<string[]>(
  "jbfinder-notifications-read",
  [],
  (v) => Array.isArray(v),
);

export function useNotifications() {
  const all = useStore(store);
  const read = useStore(readStore);

  const notifications = all.map((n) => ({
    ...n,
    read: read.includes(n.id),
  }));

  const unreadCount = notifications.filter((n) => !n.read).length;

  const push = useCallback((notification: AppNotification) => {
    store.set((prev) =>
      prev.some((n) => n.id === notification.id)
        ? prev
        : [notification, ...prev].slice(0, 50),
    );
  }, []);

  const markRead = useCallback((id: string) => {
    readStore.set((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const markAllRead = useCallback(() => {
    readStore.set(all.map((n) => n.id));
  }, [all]);

  const clearNotifications = useCallback(() => {
    store.reset();
    readStore.reset();
  }, []);

  return {
    notifications,
    unreadCount,
    push,
    markRead,
    markAllRead,
    clearNotifications,
  };
}
