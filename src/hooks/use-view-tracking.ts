"use client";

import * as React from "react";

/**
 * Count one detail-page view, once.
 *
 * ## The three ways this gets double-counted, and the guard for each
 *
 * 1. **React re-renders.** A plain `fetch` in a component body fires on
 *    every render. This lives in an effect keyed on the id, so it fires
 *    when the id changes and not otherwise.
 * 2. **Strict Mode double-invocation.** Development mounts every effect
 *    twice on purpose. A ref records which ids this module has already
 *    sent, so the second invocation is a no-op — otherwise every developer
 *    looking at a page would count two views and nobody would notice until
 *    the numbers were wrong in production too.
 * 3. **Refreshing the page.** Not guarded here at all, deliberately. The
 *    server deduplicates on (opportunity, viewer, UTC day), which is the
 *    only place it can be done reliably — a client-side guard dies with
 *    the tab.
 *
 * Failures are swallowed. A view is a side-effect of reading a page and
 * must never be able to interrupt reading it.
 */

/** Ids already reported by this page load. Survives Strict Mode remounts. */
const reported = new Set<string>();

export function useViewTracking(opportunityId: string | null | undefined) {
  React.useEffect(() => {
    if (!opportunityId) return;
    if (reported.has(opportunityId)) return;
    reported.add(opportunityId);

    const controller = new AbortController();

    void fetch(`/api/opportunities/${opportunityId}/view`, {
      method: "POST",
      signal: controller.signal,
    }).catch(() => {
      /*
       * Silent by design. If the view did not count, the reader still has
       * the page, and the alternative — surfacing a tracking error on a
       * job listing — is strictly worse than a number being one short.
       *
       * The id stays in `reported` so a failure does not turn into a
       * retry loop on re-render.
       */
    });

    return () => controller.abort();
  }, [opportunityId]);
}
