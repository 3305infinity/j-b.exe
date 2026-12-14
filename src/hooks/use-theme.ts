"use client";

import { useSyncExternalStore } from "react";

export type Theme = "dark" | "light";

const STORAGE_KEY = "jbfinder-theme";

/**
 * The DOM is the source of truth for the theme — the inline script below
 * applies it before first paint, and React subscribes to it. Reading through
 * `useSyncExternalStore` keeps server and client snapshots explicit instead of
 * syncing state inside an effect.
 */

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

function getSnapshot(): Theme {
  return document.documentElement.classList.contains("dark")
    ? "dark"
    : "light";
}

/** Must match the default applied by `themeInitScript`. */
function getServerSnapshot(): Theme {
  return "light";
}

export function setTheme(next: Theme) {
  document.documentElement.classList.toggle("dark", next === "dark");
  document.documentElement.style.colorScheme = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* storage unavailable — the theme still applies for this session */
  }
  emit();
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  return {
    theme,
    setTheme,
    toggleTheme: () => setTheme(theme === "dark" ? "light" : "dark"),
  };
}

/**
 * Inlined in <head> so the stored theme is on <html> before first paint.
 * Without it the page flashes the default theme on every reload.
 *
 * Light is the default for a first visit. Dark is still a theme, still
 * toggleable, and still remembered once chosen — it is just no longer
 * what someone gets before they have said anything.
 *
 * Note this reads the stored choice only, not `prefers-color-scheme`.
 * Someone whose OS is dark still lands on light here; honouring the OS
 * would hand them back the thing we are moving away from.
 */
export const themeInitScript = `
(function () {
  try {
    var stored = localStorage.getItem("${STORAGE_KEY}");
    var theme = stored === "light" || stored === "dark" ? stored : "light";
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.style.colorScheme = theme;
  } catch (e) {
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "light";
  }
})();
`;
