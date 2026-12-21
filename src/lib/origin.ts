/**
 * Origin checking for state-changing requests.
 *
 * Session cookies are set `SameSite=Lax`, which already stops a form or a
 * `fetch` on another site from carrying them on a POST. That is the main
 * defence and it is a good one. This is the second line, for the cases Lax
 * does not cover:
 *
 *   * a browser old enough to treat an absent SameSite as None
 *   * a sibling subdomain, which is same-site but not same-origin — on a
 *     deployment where somebody else can get a hostname under the same
 *     registrable domain, Lax is not a boundary at all
 *   * a `<form>` POST, which Lax permits on top-level navigation in some
 *     browser versions
 *
 * GET and HEAD are deliberately not checked: they must not change state,
 * and checking them would break ordinary cross-site linking.
 *
 * No imports, so this runs in middleware on the edge as well as in a
 * route handler, and can be tested as a plain function.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Hosts allowed to originate a mutating request. */
export function allowedOrigins(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const origins = new Set<string>();

  const add = (value: string | undefined) => {
    if (!value) return;
    try {
      origins.add(new URL(value).origin);
    } catch {
      /* a malformed env var is not an origin */
    }
  };

  add(env.BETTER_AUTH_URL);
  add(env.NEXT_PUBLIC_APP_URL);

  // Additional origins for a preview deployment or a second domain, comma
  // separated. There is deliberately no syntax here for "any".
  for (const extra of (env.ALLOWED_ORIGINS ?? "").split(",")) {
    add(extra.trim());
  }

  return origins;
}

export const CROSS_ORIGIN = {
  error: "This request did not come from the app",
  code: "CROSS_ORIGIN",
} as const;

/**
 * The origin this request was actually addressed to.
 *
 * ## Why `nextUrl.origin` is not enough
 *
 * Next normalises `nextUrl` to the origin the server was configured with,
 * so a dev server started on `localhost:3000` reports that origin even
 * when the request arrived at `http://127.0.0.1:3000`. The browser sends
 * an honest `Origin: http://127.0.0.1:3000`, the two do not match, and a
 * genuinely same-origin request is refused as cross-origin. In practice
 * that broke every mutating request — signing in, voting, applying — for
 * anybody who typed `127.0.0.1` instead of `localhost`, or who opened the
 * site from their phone on the LAN address.
 *
 * ## Why trusting `Host` here is sound
 *
 * `Host` is attacker-controllable in a hand-made request, but this check
 * only matters when a browser is carrying somebody's cookie, and a
 * browser sets both of these itself. A page on `evil.com` making a
 * cross-site request to us sends `Origin: https://evil.com` with
 * `Host: <our host>` — they differ, and it is refused. The attacker
 * cannot forge `Origin`, which is the header this comparison rests on.
 * Comparing `Origin` against `Host` is the standard CSRF check.
 */
export function selfOriginFrom(
  headers: { get(name: string): string | null },
  fallback: string,
): string {
  // `x-forwarded-host` is what a proxy rewrote the original host to; it
  // may carry a list, of which the first entry is the client-facing one.
  const host = (headers.get("x-forwarded-host") ?? headers.get("host"))
    ?.split(",")[0]
    ?.trim();
  if (!host) return fallback;

  const forwardedProto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  let protocol = forwardedProto;
  if (!protocol) {
    try {
      protocol = new URL(fallback).protocol.replace(":", "");
    } catch {
      protocol = "http";
    }
  }

  return `${protocol}://${host}`;
}

/**
 * Whether an origin names this machine or the network it is on.
 *
 * Used to decide which extra origins a *development* server will answer
 * to, so that opening the app at `127.0.0.1`, or at the LAN address from
 * a phone, is not treated as an attack. It is never consulted in
 * production, where the allowed origins are only ever the configured
 * ones — a deployment that trusted whatever `Host` it was sent would
 * have no origin check at all.
 */
export function isLocalOrigin(origin: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(origin).hostname;
  } catch {
    return false;
  }

  // IPv6 arrives bracketed in a URL and `hostname` keeps the brackets.
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();

  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  if (/^127\./.test(host)) return true;

  // RFC 1918, the ranges a home or office network actually uses.
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;

  return false;
}

/**
 * Whether this request is allowed to change state.
 *
 * `selfOrigin` is the origin the request arrived on, which is trusted
 * because it is derived from the server's own view of the URL rather than
 * from a header the caller controls. It is included so a deployment that
 * has not set any env var still defends itself.
 */
export function isAllowedOrigin(
  method: string,
  origin: string | null,
  /**
   * One origin, or every origin that counts as "this server". More than
   * one because the host the request arrived on and the origin the
   * framework reports can legitimately differ — see `selfOriginFrom`.
   */
  selfOrigin: string | readonly string[],
  env?: Record<string, string | undefined>,
): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true;

  /*
   * A missing Origin is allowed through.
   *
   * Browsers send it on every cross-origin request and on every
   * same-origin one that is not a plain navigation, so its absence means
   * the caller is not a browser — curl, a server-side script, a mobile
   * client. Those cannot be tricked into carrying someone else's cookie,
   * which is the entire attack this is about, and they still have to pass
   * `requireUser` or `requireAdmin` to get anywhere.
   *
   * Rejecting them would break every scripted client and buy nothing: an
   * attacker who can set headers can set this one.
   */
  if (!origin) return true;

  const selves = typeof selfOrigin === "string" ? [selfOrigin] : selfOrigin;
  if (selves.includes(origin)) return true;

  return allowedOrigins(env).has(origin);
}
