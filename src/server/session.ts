import "server-only";

import { headers } from "next/headers";
import { NextResponse } from "next/server";

import { auth } from "@/server/auth";

/**
 * Who is making this request.
 *
 * Replaces the anonymous-cookie scheme this file used to hold. That was a
 * stepping stone and is gone: a session now means a real account, verified
 * against a signed token Better Auth issued, and every user-owned row is
 * keyed to `User.id`.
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
}

/** The signed-in user, or null. Never creates anything. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return null;

  const user = session.user;
  return {
    id: user.id,
    email: user.email,
    name: user.name ?? "",
    emailVerified: Boolean(user.emailVerified),
    image: user.image ?? null,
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
