"use client";

import { useSyncExternalStore } from "react";

/**
 * A tiny localStorage-backed store.
 *
 * There is no backend in this build — every mutation lives in the visitor's
 * own browser and nothing is sent anywhere. Reading through
 * `useSyncExternalStore` keeps the server snapshot explicit, which avoids
 * hydration mismatches and the "setState inside an effect" anti-pattern.
 *
 * Swapping these for server-backed mutations later means changing `set()`
 * here, not the components.
 */
export interface PersistentStore<T> {
  get: () => T;
  getServerSnapshot: () => T;
  set: (updater: T | ((prev: T) => T)) => void;
  reset: () => void;
  subscribe: (listener: () => void) => () => void;
}

export function createPersistentStore<T>(
  key: string,
  initial: T,
  /** Optional guard so malformed stored data falls back to `initial`. */
  isValid: (value: unknown) => boolean = () => true,
): PersistentStore<T> {
  let state: T | null = null;
  const listeners = new Set<() => void>();

  function load(): T {
    if (state !== null) return state;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        state = isValid(parsed) ? (parsed as T) : initial;
      } else {
        state = initial;
      }
    } catch {
      state = initial;
    }
    return state;
  }

  function persist(value: T) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage unavailable — the change still applies for this session */
    }
  }

  function emit() {
    listeners.forEach((l) => l());
  }

  return {
    get: load,
    getServerSnapshot: () => initial,

    set(updater) {
      const prev = load();
      const next =
        typeof updater === "function"
          ? (updater as (p: T) => T)(prev)
          : updater;
      state = next;
      persist(next);
      emit();
    },

    reset() {
      state = initial;
      try {
        localStorage.removeItem(key);
      } catch {
        /* ignore */
      }
      emit();
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Subscribe a component to a persistent store. */
export function useStore<T>(store: PersistentStore<T>): T {
  return useSyncExternalStore(
    store.subscribe,
    store.get,
    store.getServerSnapshot,
  );
}
