import "server-only";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";

import { getPrisma } from "@/server/db";

/**
 * Anonymous sessions.
 *
 * There is no sign-up yet, but saved jobs and the application tracker have to
 * survive a refresh and live in Postgres rather than in a browser. So a
 * visitor gets an opaque cookie, and that cookie maps to a real `User` row.
 *
 * This is a deliberate stepping stone, not a pretend auth system:
 *  - the cookie identifies a browser, not a person
 *  - it is httpOnly and sameSite=lax, so it is not readable from JS
 *  - when real sign-in arrives, the same User row gets an email and the
 *    session column is dropped — no data migration needed
 *
 * Nothing here is a security boundary. Two people sharing a browser share a
 * session, which is correct for a bookmark list and wrong for anything
 * sensitive — so nothing sensitive is stored against it.
 */

const COOKIE = "noddy_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export interface SessionUser {
  id: string;
  sessionId: string;
  name: string;
  email: string | null;
}

/** Reads the session cookie without creating one. */
export async function readSessionId(): Promise<string | null> {
  const store = await cookies();
  return store.get(COOKIE)?.value ?? null;
}

/**
 * Returns the current user, creating an anonymous one if needed.
 *
 * Route handlers can set cookies, so this is safe to call from them. It is
 * NOT safe to call during static rendering, which is why every route using
 * it is `force-dynamic`.
 */
export async function getOrCreateSessionUser(): Promise<SessionUser> {
  const db = getPrisma();
  const store = await cookies();

  const existingId = store.get(COOKIE)?.value;

  if (existingId) {
    const user = await db.user.findUnique({ where: { sessionId: existingId } });
    if (user) {
      return {
        id: user.id,
        sessionId: existingId,
        name: user.name,
        email: user.email,
      };
    }
    // Cookie points at a user that no longer exists (a reset database, say).
    // Fall through and mint a fresh one rather than erroring.
  }

  const sessionId = randomUUID();
  const user = await db.user.create({
    data: { sessionId, name: "" },
  });

  store.set(COOKIE, sessionId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });

  return { id: user.id, sessionId, name: user.name, email: user.email };
}

/**
 * Returns the current user, or null when the visitor has no session yet.
 *
 * Used by read-only endpoints so that merely loading a page does not create
 * a database row for every crawler that passes through.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  const sessionId = await readSessionId();
  if (!sessionId) return null;

  const user = await getPrisma().user.findUnique({ where: { sessionId } });
  if (!user) return null;

  return {
    id: user.id,
    sessionId,
    name: user.name,
    email: user.email,
  };
}
