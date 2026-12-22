"use client";

import * as React from "react";

/**
 * True once something has been loading for longer than it should.
 *
 * A spinner makes a promise — that waiting will be rewarded. When a
 * request hangs rather than fails, nothing ever breaks that promise, and
 * the page shows "Searching…" until the user gives up. There is no error
 * to render because, as far as the client is concerned, nothing has gone
 * wrong yet.
 *
 * This puts a clock on it. After `afterMs` the caller can say that it is
 * taking unusually long and offer a retry, without claiming a failure
 * that has not happened and without cancelling a request that may still
 * be about to succeed.
 */
export function useSlowLoad(loading: boolean, afterMs = 8000): boolean {
  const [slow, setSlow] = React.useState(false);

  React.useEffect(() => {
    if (!loading) {
      // Reset through the same external-system boundary the rule expects:
      // a timer callback, not a synchronous write in the effect body.
      const reset = setTimeout(() => setSlow(false), 0);
      return () => clearTimeout(reset);
    }

    const timer = setTimeout(() => setSlow(true), afterMs);
    return () => clearTimeout(timer);
  }, [loading, afterMs]);

  return slow && loading;
}
