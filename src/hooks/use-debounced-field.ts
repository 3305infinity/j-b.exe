"use client";

import { useEffect, useState } from "react";

/**
 * A text field that types instantly but only writes upstream once typing
 * settles — used wherever a committed value lives in the URL, so every
 * keystroke doesn't push a history entry.
 *
 * External changes (a filter chip removed, a reset) flow back in via React's
 * documented "adjust state during render" pattern rather than an effect, which
 * keeps it off the compiler's cascading-render rule.
 */
export function useDebouncedField(
  external: string,
  commit: (next: string) => void,
  delay = 300,
): [string, (next: string) => void] {
  const [local, setLocal] = useState(external);
  const [lastExternal, setLastExternal] = useState(external);

  if (external !== lastExternal) {
    setLastExternal(external);
    setLocal(external);
  }

  useEffect(() => {
    if (local === external) return;
    const id = setTimeout(() => commit(local), delay);
    return () => clearTimeout(id);
  }, [local, external, commit, delay]);

  return [local, setLocal];
}

/**
 * Runs `onChange` once when `key` changes, without an effect.
 * Returns nothing — callers pass a setState-style reset.
 */
export function useResetOnChange(key: string, reset: () => void): void {
  const [lastKey, setLastKey] = useState(key);
  if (lastKey !== key) {
    setLastKey(key);
    reset();
  }
}
