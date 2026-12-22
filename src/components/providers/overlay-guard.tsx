"use client";

import * as React from "react";
import { usePathname } from "next/navigation";

/**
 * Releases the page if an overlay leaves the body locked.
 *
 * ## The failure this exists for
 *
 * A modal menu or dialog takes the page hostage while it is open, and that
 * is correct: Radix sets `pointer-events: none` on `document.body` so a
 * click cannot land on the content behind an open menu, and locks scroll
 * so the page does not slide underneath it. Both are undone when the
 * overlay closes.
 *
 * Unless it does not close. If the component unmounts in the same tick as
 * a navigation — which is exactly what happens when a menu item is a
 * `<Link>`, and what a usability test on 2026-12-22 reported as taps being
 * "intercepted by another element" on mobile — the cleanup can lose the
 * race and the styles stay on `<body>`. The page then looks completely
 * normal and ignores every tap. There is no way for a user to recover from
 * that except reloading, and nothing on screen suggests reloading.
 *
 * ## Why it is safe
 *
 * It only ever *removes* inline styles, never adds them, and only after
 * confirming no overlay is actually open. The DOM is the source of truth
 * rather than any React state: Radix marks live overlays with
 * `data-state="open"`, so if the document contains one, the lock is real
 * and is left alone. Running after a frame gives any legitimate close
 * animation and Radix's own cleanup the chance to finish first.
 *
 * This is a safety net under the real fix, not the fix. Menus close
 * themselves on outside click, Escape, selection and route change; this
 * catches the case where that still somehow did not happen, because the
 * cost of being wrong is a user who cannot use the site at all.
 */

/** Selectors Radix puts on an overlay that is genuinely open. */
const OPEN_OVERLAY =
  '[data-state="open"][role="dialog"],' +
  '[data-state="open"][role="menu"],' +
  '[data-state="open"][data-radix-popper-content-wrapper],' +
  '[data-radix-popper-content-wrapper] [data-state="open"]';

function releaseIfNothingIsOpen() {
  if (typeof document === "undefined") return;
  if (document.querySelector(OPEN_OVERLAY)) return;

  const { body } = document;

  // `pointer-events: none` on the body is the one that makes the page
  // look fine and answer nothing.
  if (body.style.pointerEvents === "none") body.style.removeProperty("pointer-events");
  if (body.style.overflow === "hidden") body.style.removeProperty("overflow");
}

export function OverlayGuard() {
  const pathname = usePathname();

  React.useEffect(() => {
    /*
     * Two passes. The first runs after the browser has painted the new
     * route, which is when a stuck style becomes visible to the user; the
     * second covers a close animation that outlives it. Both are cheap —
     * one `querySelector` against a selector that matches nothing almost
     * every time.
     */
    const frame = requestAnimationFrame(releaseIfNothingIsOpen);
    const timer = setTimeout(releaseIfNothingIsOpen, 400);

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [pathname]);

  return null;
}
