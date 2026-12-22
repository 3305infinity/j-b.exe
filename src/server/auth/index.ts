import "server-only";

import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";

import { allowedOrigins, isLocalOrigin, selfOriginFrom } from "@/lib/origin";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "@/lib/password-rules";
import { SITE } from "@/lib/site";
import { getPrisma } from "@/server/db";
import { sendEmail } from "@/server/auth/email";

/**
 * Authentication.
 *
 * Better Auth owns password hashing (scrypt), session tokens, verification
 * tokens and cookie handling. That is deliberate: hand-rolled password and
 * session cryptography is the single most expensive thing to get subtly
 * wrong, and nothing about this product justifies writing it.
 *
 * What this file is responsible for:
 *
 *  - keeping the secret server-side and refusing to boot without one
 *  - cookie flags: httpOnly, sameSite=lax, secure in production
 *  - rate limits on the endpoints worth attacking
 *  - sending (or honestly failing to send) verification and reset mail
 *
 * Nothing here is reachable from the browser bundle. The client talks to
 * `/api/auth/*` and gets back a cookie it cannot read.
 */

/**
 * The signing secret.
 *
 * In production a missing secret is fatal — Better Auth would otherwise fall
 * back to a development default, and every session token in the deployment
 * would be forgeable by anyone who read the source.
 */
function resolveSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();

  if (secret && secret.length >= 32) return secret;

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "BETTER_AUTH_SECRET is required in production and must be at least 32 " +
        "characters. Generate one with: openssl rand -base64 32",
    );
  }

  if (secret) {
    console.warn(
      "[auth] BETTER_AUTH_SECRET is shorter than 32 characters. " +
        "This is tolerated in development only.",
    );
    return secret;
  }

  console.warn(
    "[auth] BETTER_AUTH_SECRET is not set. Using a fixed development " +
      "secret — sessions are NOT secure. Set one before deploying.",
  );
  return "development-only-insecure-secret-do-not-deploy";
}

/**
 * A tunable limit, clamped to a sane band.
 *
 * Clamped rather than trusted: a typo in an env var should not silently
 * remove a throttle, so a value outside the band falls back to the default.
 */
function envInt(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    console.warn(
      `[auth] ${name}="${raw}" is outside ${min}–${max}; using ${fallback}.`,
    );
    return fallback;
  }
  return value;
}

export const APP_URL =
  process.env.BETTER_AUTH_URL?.trim() ||
  process.env.NEXT_PUBLIC_APP_URL?.trim() ||
  "http://localhost:3000";

const isProduction = process.env.NODE_ENV === "production";

export const auth = betterAuth({
  appName: SITE.name,
  secret: resolveSecret(),
  baseURL: APP_URL,

  /**
   * Which origins may post credentials here.
   *
   * Better Auth defaults this to `baseURL` alone, which is correct in
   * production and wrong on a development machine: `baseURL` falls back
   * to `http://localhost:3000`, so opening the app at `127.0.0.1:3000`
   * — the same server, by its other name — made every sign-in fail with
   * `INVALID_ORIGIN`, and so did reaching it from a phone on the LAN
   * address.
   *
   * So outside production the origin the request actually arrived on is
   * trusted as well, but only when it names this machine or the local
   * network. In production the list is exactly the configured origins,
   * unchanged; a deployment that trusted the `Host` header it was handed
   * would not be checking anything.
   */
  trustedOrigins: (request) => {
    const origins = allowedOrigins();
    origins.add(APP_URL);

    // Better Auth may evaluate this without a request in hand, in which
    // case there is no host to read and the configured origins stand.
    if (!isProduction && request) {
      const self = selfOriginFrom(request.headers, APP_URL);
      if (isLocalOrigin(self)) origins.add(self);
    }

    return [...origins];
  },

  database: prismaAdapter(getPrisma(), { provider: "postgresql" }),

  emailAndPassword: {
    enabled: true,
    /**
     * Eight is the NIST floor and the longest password anyone reliably types
     * on a phone keyboard is the real upper bound. Length is checked again
     * server-side by Better Auth itself, so a client that skips validation
     * gains nothing.
     *
     * Imported rather than written here so the sign-up form's live
     * checklist cannot promise a different rule from the one enforced.
     */
    minPasswordLength: PASSWORD_MIN_LENGTH,
    maxPasswordLength: PASSWORD_MAX_LENGTH,

    /**
     * Sign-in is allowed before the address is verified.
     *
     * Blocking it would strand every user behind an email we cannot yet
     * deliver (see `./email`). Instead the app shows an unverified banner and
     * nothing is gated on verification — which is honest about what the
     * verification currently proves, namely very little.
     */
    requireEmailVerification: false,

    async sendResetPassword({ user, url }) {
      await sendEmail({
        to: user.email,
        subject: `Reset your ${SITE.name} password`,
        text: [
          `Someone asked to reset the password for ${user.email}.`,
          "",
          "Open this link to choose a new one. It expires in an hour:",
          url,
          "",
          "If this wasn't you, ignore this message — nothing has changed.",
        ].join("\n"),
      });
    },

    resetPasswordTokenExpiresIn: 60 * 60, // one hour
  },

  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    expiresIn: 60 * 60 * 24, // one day

    async sendVerificationEmail({ user, url }) {
      await sendEmail({
        to: user.email,
        subject: `Confirm your email for ${SITE.name}`,
        text: [
          `Welcome to ${SITE.name}.`,
          "",
          "Confirm this address by opening the link below:",
          url,
          "",
          "The link is good for 24 hours.",
        ].join("\n"),
      });
    },
  },

  session: {
    expiresIn: 60 * 60 * 24 * 30, // thirty days
    /** Slides the expiry when a session is used inside the last week. */
    updateAge: 60 * 60 * 24,
    cookieCache: {
      enabled: true,
      maxAge: 60 * 5,
    },
  },

  advanced: {
    /**
     * `useSecureCookies` adds the Secure flag, which a browser refuses to
     * accept over plain HTTP — so it must stay off for local development and
     * on everywhere else.
     */
    useSecureCookies: isProduction,
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
    },
  },

  /**
   * Throttling, counted in Postgres so it survives a restart and works
   * without Redis. The defaults apply to every auth endpoint; the explicit
   * rules cover the ones worth attacking — credential stuffing on sign-in,
   * account farming on sign-up, and reset-mail flooding.
   *
   * Limits are tunable per deployment but can never be turned off: there is
   * no "disabled" switch, only a different ceiling. The sign-up allowance in
   * particular has to be raised on a test host, because an end-to-end suite
   * legitimately creates several accounts a minute — see AUTH_SIGNUP_MAX.
   */
  rateLimit: {
    enabled: true,
    storage: "database",
    modelName: "rateLimit",
    window: 60,
    max: 30,
    customRules: {
      "/sign-in/email": { window: 60, max: envInt("AUTH_SIGNIN_MAX", 5, 1, 50) },
      /*
       * Sign-up: ten per ten minutes, per IP.
       *
       * This was five per *hour*, and a live usability test on 2026-12-22
       * failed because of it: three of five testers were refused. Better
       * Auth keys this bucket on the client IP and the path
       * (`createRateLimitKey(ip, path)`), so a shared NAT — an office, a
       * campus, a café, a hostel — is one bucket. Five accounts an hour is
       * not an abuse ceiling for a network; it is an abuse ceiling for a
       * household, applied to a building.
       *
       * The window matters as much as the ceiling. An hour-long window
       * means a legitimate user who loses the race has no recovery path
       * inside any realistic session, which is how "try again later"
       * becomes "give up". Ten minutes is a wait somebody will actually
       * sit through, and the retry time is now shown to them (see
       * `retryAfterSeconds` in lib/auth-client).
       *
       * Sixty sign-ups an hour from one address is still a low ceiling —
       * Better Auth's own default for this path is three per ten seconds,
       * which is 1,080 — and account farming has to get past email
       * verification regardless. Raise it on a test host; it cannot be
       * switched off.
       */
      "/sign-up/email": {
        window: envInt("AUTH_SIGNUP_WINDOW", 600, 60, 86_400),
        max: envInt("AUTH_SIGNUP_MAX", 10, 1, 200),
      },
      "/request-password-reset": {
        window: 60 * 15,
        max: envInt("AUTH_RESET_MAX", 3, 1, 100),
      },
      "/forget-password": {
        window: 60 * 15,
        max: envInt("AUTH_RESET_MAX", 3, 1, 100),
      },
      "/reset-password": {
        window: 60 * 15,
        max: envInt("AUTH_RESET_MAX", 5, 1, 100),
      },
      "/send-verification-email": {
        window: 60 * 15,
        max: envInt("AUTH_RESET_MAX", 3, 1, 100),
      },
    },
  },

  user: {
    modelName: "user",
    /**
     * Fields the app owns but Better Auth should leave alone. They are
     * declared so the adapter knows they exist; none is client-writable
     * through the auth endpoints — profile edits go through `/api/me`,
     * which validates them.
     */
    additionalFields: {
      onboardedAt: { type: "date", required: false, input: false },
      /*
       * `input: false` is the whole security of this field. It tells Better
       * Auth to drop `role` if it ever arrives in a sign-up or update body,
       * so POSTing `{ email, password, role: "ADMIN" }` at the registration
       * endpoint creates an ordinary user. There is no endpoint, anywhere,
       * that writes this column — it is set by `npm run grant-admin` from a
       * terminal, and read back out of the database on every request.
       */
      role: { type: "string", required: false, input: false },
    },
  },

  // Must be last: it lets Better Auth set cookies from server actions.
  plugins: [nextCookies()],
});

export type Session = typeof auth.$Infer.Session;
