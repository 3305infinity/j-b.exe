import { NextResponse } from "next/server";

/**
 * Cache policy for API responses, stated once.
 *
 * ## The failure this is shaped to prevent
 *
 * A shared CDN keys on the URL. It does not know that `/api/stats`
 * returns one reader's saved-job count when a session cookie is present
 * and public totals when it is not. Put `s-maxage` on that route and the
 * first authenticated response is served to every anonymous visitor for
 * the next five minutes — and to the next signed-in person too.
 *
 * So there are two functions and no default. A route picks `publicJson`
 * only if its body is identical for everyone; anything that reads a
 * session uses `privateJson`. Having to name which one makes the
 * question impossible to skip, which a single `cache()` helper with
 * options would not.
 *
 * ## Why errors are never cached
 *
 * `publicJson` applies the caching header only to 2xx. A 500 from a
 * momentary pooler shortage, cached for five minutes, turns a blip into
 * an outage — and `stale-while-revalidate` would then keep serving it
 * past its own lifetime.
 */

/** Seconds the CDN may serve a response without asking again. */
const DEFAULT_S_MAXAGE = Number(process.env.API_CACHE_S_MAXAGE ?? 300);

/**
 * Seconds past that during which a stale copy may be served while a
 * fresh one is fetched behind it. Twice `s-maxage`: a listing that is
 * fifteen minutes out of date is not a correctness problem for a job
 * board, and the alternative is a thundering herd onto a 500 MB-RAM
 * free-tier database every time a popular query expires.
 */
const DEFAULT_SWR = Number(process.env.API_CACHE_SWR ?? 600);

export interface PublicCacheOptions {
  sMaxAge?: number;
  staleWhileRevalidate?: number;
}

/**
 * A response that is byte-identical for every caller.
 *
 * Only use this where the handler reads no session, no cookie and no
 * request header that varies by user. `verify:cache` asserts that every
 * route using it is free of `getSessionUser`.
 */
export function publicJson(
  body: unknown,
  init: ResponseInit & PublicCacheOptions = {},
): NextResponse {
  const {
    sMaxAge = DEFAULT_S_MAXAGE,
    staleWhileRevalidate = DEFAULT_SWR,
    ...responseInit
  } = init;

  const response = NextResponse.json(body, responseInit);
  const status = response.status;

  if (status >= 200 && status < 300) {
    /*
     * `max-age=0` is load-bearing, not decoration.
     *
     * `s-maxage` binds shared caches only. A response carrying neither
     * `max-age` nor `Expires` leaves the browser to guess a freshness
     * lifetime heuristically, so without this a reader could save a job
     * and still be served the old list from their own disk cache, with
     * nothing on the server able to correct it. Zero sends them back to
     * the CDN every time — which is where the saving is anyway: the CDN
     * answers without waking a function or touching the database.
     */
    response.headers.set(
      "Cache-Control",
      `public, max-age=0, s-maxage=${sMaxAge}, stale-while-revalidate=${staleWhileRevalidate}`,
    );
  } else {
    // An error must never be the thing a CDN remembers.
    response.headers.set("Cache-Control", "no-store");
  }

  return response;
}

/**
 * A response that belongs to one reader.
 *
 * `no-store` rather than `private, max-age=0`: the browser cache is not
 * the risk here, a shared cache in front of the app is, and `no-store`
 * is the directive every intermediary understands the same way.
 */
export function privateJson(
  body: unknown,
  init: ResponseInit = {},
): NextResponse {
  const response = NextResponse.json(body, init);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
