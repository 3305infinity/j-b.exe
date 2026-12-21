import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

import { CROSS_ORIGIN, isAllowedOrigin, selfOriginFrom } from "@/lib/origin";

/**
 * Route protection, first pass.
 *
 * This is an **optimistic** check: it only looks for the presence of a
 * session cookie, because middleware runs on the edge and cannot reach the
 * database. A forged or expired cookie gets past it.
 *
 * That is fine, and deliberate, because nothing here is the security
 * boundary. The real check happens in every protected route handler via
 * `requireUser()`, which validates the session against Postgres. Middleware
 * exists so a signed-out visitor lands on the login page instead of watching
 * a dashboard render and then fill with empty states.
 *
 * Explore and job detail stay public on purpose — people should be able to
 * browse and share listings without an account.
 */

/** Pages that need an account. Everything else is public. */
const PROTECTED = [
  "/saved",
  "/applications",
  "/dashboard",
  "/insights",
  "/profile",
  "/settings",
  "/onboarding",
];

/** Pages that make no sense once you are signed in. */
const AUTH_PAGES = ["/login", "/signup", "/forgot-password"];

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  /*
   * Cross-origin writes are refused before anything else runs.
   *
   * Done here rather than per handler because it has to hold for every
   * mutating route, including ones added later by someone who has not
   * read this file. `SameSite=Lax` on the session cookie is the primary
   * defence; this covers the gaps — see `lib/origin`.
   */
  if (
    !isAllowedOrigin(request.method, request.headers.get("origin"), [
      /*
       * The host the request actually arrived on, first. `nextUrl.origin`
       * alone reports the origin the server was configured with, so a
       * dev server on `localhost:3000` rejected its own requests when the
       * browser was pointed at `127.0.0.1:3000` or the LAN address.
       * Both are kept, so nothing that passed before stops passing.
       */
      selfOriginFrom(request.headers, request.nextUrl.origin),
      request.nextUrl.origin,
    ])
  ) {
    return NextResponse.json(CROSS_ORIGIN, { status: 403 });
  }

  /*
   * API routes get the origin check above and nothing else.
   *
   * The redirects below are for people looking at pages; an API caller
   * without a session needs a 401 it can branch on, which the handler's
   * own `requireUser` returns.
   */
  if (pathname.startsWith("/api")) return NextResponse.next();

  const hasSession = Boolean(getSessionCookie(request));

  if (!hasSession && PROTECTED.some((p) => pathname.startsWith(p))) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    // Carries the original destination so sign-in returns the user to the
    // page — and the job — they were actually looking at.
    url.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(url);
  }

  if (hasSession && AUTH_PAGES.some((p) => pathname.startsWith(p))) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  /**
   * Everything except Next internals and static files.
   *
   * API routes are included now — not for authentication, which they do
   * themselves and authoritatively, but so the cross-origin check above
   * covers them. They used to be excluded entirely, which meant every
   * mutating endpoint relied on the session cookie's SameSite flag alone.
   */
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.).*)"],
};
