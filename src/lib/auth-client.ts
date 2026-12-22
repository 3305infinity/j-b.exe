"use client";

import { createAuthClient } from "better-auth/react";

/**
 * The browser half of authentication.
 *
 * It holds no secrets and no tokens. Every call goes to `/api/auth/*` and the
 * only thing that comes back is an httpOnly cookie the page cannot read —
 * which is the point: a token in `localStorage` is readable by any script
 * that gets injected, and this app never puts one there.
 */
export const authClient = createAuthClient({
  // Same origin. Set NEXT_PUBLIC_APP_URL only if auth is hosted elsewhere.
  baseURL: process.env.NEXT_PUBLIC_APP_URL || undefined,
});

export const {
  signIn,
  signUp,
  signOut,
  useSession,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
} = authClient;

/**
 * Turns a Better Auth error into something worth showing a person.
 *
 * Two different failures used to collapse into one unhelpful sentence:
 * "your credentials are wrong" and "the server fell over". They need
 * opposite responses from the user — retype the password, versus go and
 * restart the thing — so they are now told apart by status before the error
 * code is consulted at all. A 500 with an empty body, which is exactly what
 * a crashed dev server returns, used to read as "Something went wrong.
 * Please try again", and retrying forever was the worst possible advice.
 *
 * Credential failures stay deliberately vague in the other direction: "no
 * account with that email" tells an attacker which addresses are registered,
 * so a wrong password and an unknown account produce the same sentence.
 */
export function authErrorMessage(
  error: { code?: string; message?: string; status?: number } | null | undefined,
  fallback = "Something went wrong. Please try again.",
): string {
  if (!error) return fallback;

  // Transport and server failures first: the code is usually absent here.
  if (error.status !== undefined) {
    if (error.status === 0) {
      return "Couldn't reach the server. Check your connection and try again.";
    }
    if (error.status === 429) {
      /*
       * Deliberately vague about *how long*. The caller that can see the
       * response reads `retryAfterSeconds` off it and says the real
       * number; this string is the fallback for callers that cannot, and
       * inventing a duration here is how the sign-up form came to promise
       * "wait a minute" for what was then an hour-long window.
       */
      return "Too many attempts from this network. Wait for the cooldown to finish and try again.";
    }
    if (error.status === 403) {
      return "That request was blocked. Reload the page and try again.";
    }
    if (error.status >= 500) {
      return process.env.NODE_ENV === "development"
        ? `The server returned ${error.status}. If this is your dev server, restart it — a stale one left running after a schema change fails every request.`
        : "The server is having trouble right now. Please try again shortly.";
    }
  }

  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
    case "INVALID_EMAIL":
    case "INVALID_PASSWORD":
      return "That email and password don't match an account.";
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "An account with that email already exists. Try signing in.";
    case "PASSWORD_TOO_SHORT":
      return "Passwords need at least 8 characters.";
    case "PASSWORD_TOO_LONG":
      return "That password is too long — 128 characters maximum.";
    case "INVALID_TOKEN":
    case "TOKEN_EXPIRED":
      return "That link has expired. Request a new one.";
    case "EMAIL_NOT_VERIFIED":
      return "Confirm your email address first.";
    default:
      return error.message || fallback;
  }
}

/** True when the server refused because of throttling. */
export function isRateLimited(status: number | undefined): boolean {
  return status === 429;
}

/**
 * How long the server said to wait, in seconds, or `null` if it did not say.
 *
 * Better Auth answers a throttled request with `X-Retry-After` holding a
 * whole number of seconds (see `api/rate-limiter` in the package); the
 * app's own limiter sends the standard `Retry-After` instead, so both are
 * read. `null` is a real answer and must stay one — a form that cannot
 * learn the wait should say so rather than count down from a number
 * somebody guessed.
 *
 * Only a sane, finite, positive duration is accepted. A malformed or
 * absurd header is treated as no header at all, because a countdown from
 * `NaN` or from eleven days is worse than no countdown.
 */
const MAX_PLAUSIBLE_RETRY_SECONDS = 24 * 60 * 60;

export function retryAfterSeconds(
  response: Response | null | undefined,
): number | null {
  if (!response) return null;

  for (const header of ["x-retry-after", "retry-after"]) {
    const raw = response.headers.get(header);
    if (!raw) continue;

    const seconds = Number(raw.trim());
    if (!Number.isFinite(seconds)) continue;

    const rounded = Math.ceil(seconds);
    if (rounded > 0 && rounded <= MAX_PLAUSIBLE_RETRY_SECONDS) return rounded;
  }

  return null;
}

/** "12 seconds", "3 minutes", "1 minute 5 seconds" — never "a moment". */
export function formatWait(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const head = `${minutes} minute${minutes === 1 ? "" : "s"}`;
  if (rest === 0) return head;
  return `${head} ${rest} second${rest === 1 ? "" : "s"}`;
}
