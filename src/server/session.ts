import "server-only";

import { headers } from "next/headers";
import { NextResponse } from "next/server";

import { auth } from "@/server/auth";
import { getPrisma } from "@/server/db";

/**
 * Who is making this request.
 *
 * Replaces the anonymous-cookie scheme this file used to hold. That was a
 * stepping stone and is gone: a session now means a real account, verified
 * against a signed token Better Auth issued, and every user-owned row is
 * keyed to `User.id`.
 *
 * `server/visitor.ts` later reintroduced a signed anonymous id, and the
 * distinction between the two is worth stating plainly, because collapsing
 * it is how the old scheme became a problem in the first place. A visitor id
 * identifies a *browser* for aggregate counting — views and community votes
 * — and authorises nothing. It is never accepted in place of a session, no
 * handler consults it to decide what a request may do, and no user-owned row
 * is keyed to it. Everything in the paragraph below still holds.
 *
 * The rule the whole app depends on: **route handlers derive the user id
 * from the session, never from the request body or a path parameter.** A
 * client that sends someone else's id gains nothing, because nothing reads
 * it. The `[id]` in `/api/applications/[id]` addresses a row, and every
 * query on it is additionally scoped by `userId` — so a guessed id returns
 * 404 rather than another person's data.
 */

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  image: string | null;
  role: "USER" | "ADMIN";
}

/** The signed-in user, or null. Never creates anything. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return null;

  const user = session.user;

  /*
   * The role is read from the database, not from the session payload.
   *
   * Sessions outlive edits: revoking an administrator would otherwise
   * leave them an administrator until their token expired. One indexed
   * lookup by primary key is a cheap price for "revocation takes effect
   * on the next request".
   */
  const row = await getPrisma().user.findUnique({
    where: { id: user.id },
    select: { role: true },
  });

  return {
    id: user.id,
    email: user.email,
    name: user.name ?? "",
    emailVerified: Boolean(user.emailVerified),
    image: user.image ?? null,
    // Absent row or unknown value falls back to the least privilege.
    role: row?.role === "ADMIN" ? "ADMIN" : "USER",
  };
}

/** The 401 body every protected route returns, so the client can branch. */
export const UNAUTHENTICATED = {
  error: "Sign in to do that",
  code: "UNAUTHENTICATED",
} as const;

export function unauthenticated(): NextResponse {
  return NextResponse.json(UNAUTHENTICATED, { status: 401 });
}

/**
 * Guard for a protected route handler.
 *
 * Returns either the user or a ready-made 401, so a handler cannot forget
 * the check and still compile:
 *
 *   const guard = await requireUser();
 *   if (!guard.ok) return guard.response;
 *   // guard.user is typed and real from here on
 */
export async function requireUser(): Promise<
  { ok: true; user: SessionUser } | { ok: false; response: NextResponse }
> {
  const user = await getSessionUser();
  if (!user) return { ok: false, response: unauthenticated() };
  return { ok: true, user };
}

export const FORBIDDEN = {
  error: "You do not have access to this",
  code: "FORBIDDEN",
} as const;

/**
 * Guard for an administrator-only route handler.
 *
 * Same shape as `requireUser`, so a handler cannot forget the check and
 * still compile. The two failures are kept apart: a signed-out caller
 * gets 401 and can fix it by signing in, a signed-in non-admin gets 403
 * and cannot.
 *
 * This existed nowhere before. Every route under /api/admin — including
 * the ones that trigger syncs and reprocess extractions — answered any
 * caller on the internet, and /admin rendered the whole ingestion console
 * to anyone who typed the URL.
 */
export async function requireAdmin(): Promise<
  { ok: true; user: SessionUser } | { ok: false; response: NextResponse }
> {
  const user = await getSessionUser();
  if (!user) return { ok: false, response: unauthenticated() };
  if (user.role !== "ADMIN") {
    return {
      ok: false,
      response: NextResponse.json(FORBIDDEN, { status: 403 }),
    };
  }
  return { ok: true, user };
}

/** `true` only for a signed-in administrator. For server components. */
export async function isAdmin(): Promise<boolean> {
  const user = await getSessionUser();
  return user?.role === "ADMIN";
}
