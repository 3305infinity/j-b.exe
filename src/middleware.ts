import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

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
   * Everything except API routes, Next internals and static files. The API
   * does its own, authoritative check — running middleware there would add a
   * redirect to requests that should get a 401 instead.
   */
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.).*)"],
};
