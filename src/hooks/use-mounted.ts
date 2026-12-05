"use client";

import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};

/**
 * `false` during server render and the hydration pass, `true` afterwards.
 * Use it to gate values that cannot be prerendered — the current time, random
 * values, anything read from `window`.
 */
export function useMounted(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}
