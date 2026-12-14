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
  selfOrigin: string,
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

  if (origin === selfOrigin) return true;

  return allowedOrigins(env).has(origin);
}
