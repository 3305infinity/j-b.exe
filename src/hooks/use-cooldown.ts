"use client";

import * as React from "react";

/**
 * A countdown the server started.
 *
 * Used for rate-limit cooldowns: the server answers 429 with the number of
 * seconds left, the form starts this, and the button stays disabled until
 * it reaches zero.
 *
 * Two things it deliberately does not do:
 *
 *  - **It never polls.** Asking the server "may I yet?" on a timer is both
 *    more load and, on a fixed-window limiter, self-defeating — each probe
 *    is itself a request. The server already said how long; this counts
 *    that down locally and then re-enables the form once.
 *  - **It never invents a duration.** `start` is only ever called with a
 *    number the server supplied. When the server does not say, the caller
 *    shows a message without a countdown rather than guessing.
 *
 * The deadline is an absolute timestamp rather than a decrementing
 * counter, so a backgrounded tab — where timers are throttled hard on
 * mobile — resumes with the correct remaining time instead of a drifted
 * one.
 */
export interface Cooldown {
  /** Whole seconds left, 0 when nothing is pending. */
  remaining: number;
  /** True while the countdown is running. */
  active: boolean;
  /** Begin, or extend, a cooldown of `seconds`. */
  start: (seconds: number) => void;
  /** End it early — on unmount, or when the user edits the form. */
  clear: () => void;
}

export function useCooldown(): Cooldown {
  const [deadline, setDeadline] = React.useState<number | null>(null);
  const [now, setNow] = React.useState(() => Date.now());

  /*
   * The clock is the external system this effect subscribes to, and the
   * only state it writes is written from the interval's callback. The
   * remaining time is *derived* below rather than stored, so there is no
   * second copy of it to fall out of step with the deadline.
   */
  React.useEffect(() => {
    if (deadline === null) return;

    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      // Stop the timer by clearing what it depends on.
      if (current >= deadline) setDeadline(null);
    }, 250);

    return () => clearInterval(timer);
  }, [deadline]);

  const remaining =
    deadline === null ? 0 : Math.max(0, Math.ceil((deadline - now) / 1000));

  const start = React.useCallback((seconds: number) => {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    const current = Date.now();
    setNow(current);
    setDeadline(current + Math.ceil(seconds) * 1000);
  }, []);

  const clear = React.useCallback(() => setDeadline(null), []);

  return { remaining, active: remaining > 0, start, clear };
}
