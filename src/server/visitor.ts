import "server-only";

import { cookies, headers } from "next/headers";

import { getSessionUser, type SessionUser } from "@/server/session";
import {
  decodeVisitorCookie,
  newVisitorCookieValue,
  viewerKeyForAnon,
  viewerKeyForUser,
  VISITOR_COOKIE,
  VISITOR_MAX_AGE_SECONDS,
} from "@/server/visitor-id";

/**
 * Who is engaging with a listing, when they may not have an account.
 *
 * ## Why this exists alongside `session.ts`
 *
 * `session.ts` is the authority on *identity*: it answers "which user is
 * this", and every user-owned row — saved listings, applications, alerts —
 * is keyed to `User.id` and nothing else. That has not changed and must not.
 *
 * This module answers a weaker question: "is this the same browser as the
 * one that voted a minute ago". It exists because view counts and votes are
 * aggregate community signals rather than user-owned data, and requiring an
 * account for them would mean a view counter that under-reports most of the
 * traffic it is supposed to measure.
 *
 * The two are deliberately kept apart:
 *
 *   - A visitor id grants **no** access to anything. It is never consulted
 *     for authorisation, never accepted in place of a session, and no
 *     handler reads it to decide what a request may do.
 *   - It appears only on `OpportunityVote.anonId` and as a `viewerKey` on
 *     event rows, both of which are aggregate-only.
 *   - It is signed, so a client cannot mint ids in a loop to manufacture
 *     votes; forging one requires `BETTER_AUTH_SECRET`.
 *
 * ## Privacy
 *
 * The id is random — 16 bytes from the CSPRNG. It is not derived from an IP
 * address, a user agent, or any other property of the person, so it cannot
 * be correlated back to them or recomputed from traffic logs, and it carries
 * nothing that survives the cookie being cleared.
 *
 * For signed-in readers the viewer key is derived from the user id by HMAC
 * instead, so the event tables never store a raw user id next to a listing.
 *
 * The signing and bot-detection primitives live in `visitor-id.ts`, which
 * imports nothing but `node:crypto` so they can be verified in isolation.
 */

export {
  decodeVisitorCookie,
  looksAutomated,
  newVisitorCookieValue,
  VISITOR_COOKIE,
} from "@/server/visitor-id";

export interface Viewer {
  /** The signed-in user, when there is one. */
  user: SessionUser | null;
  /** The anonymous visitor id, when the browser presented a valid cookie. */
  anonId: string | null;
  /**
   * The opaque key used on event rows. Never a raw user id, so the event
   * tables cannot be read as "which person viewed which listing".
   */
  viewerKey: string | null;
  /**
   * Set when a cookie should be issued on the response. Route handlers must
   * write it; this module cannot, because a Server Component render has no
   * mutable cookie jar.
   */
  issue: { name: string; value: string; maxAge: number } | null;
}

/**
 * Identify the current viewer, minting an anonymous id if needed.
 *
 * `create: false` reads without ever proposing a new cookie, which is what
 * read-only paths want: a page that merely renders a vote widget should not
 * start tagging a reader who has done nothing.
 */
export async function getViewer(
  { create = false }: { create?: boolean } = {},
): Promise<Viewer> {
  const user = await getSessionUser();

  if (user) {
    /*
     * A signed-in reader is identified by their account, and any anonymous
     * cookie they happen to carry is ignored rather than merged. Merging
     * would let somebody vote anonymously, sign in, and vote again — and
     * the "one vote per voter" rule is enforced per identity column, so the
     * database would happily accept both.
     */
    return {
      user,
      anonId: null,
      viewerKey: viewerKeyForUser(user.id),
      issue: null,
    };
  }

  const jar = await cookies();
  const existing = decodeVisitorCookie(jar.get(VISITOR_COOKIE)?.value);

  if (existing) {
    return {
      user: null,
      anonId: existing,
      viewerKey: viewerKeyForAnon(existing),
      issue: null,
    };
  }

  if (!create) {
    return { user: null, anonId: null, viewerKey: null, issue: null };
  }

  const fresh = newVisitorCookieValue();
  return {
    user: null,
    anonId: fresh.id,
    viewerKey: viewerKeyForAnon(fresh.id),
    issue: {
      name: VISITOR_COOKIE,
      value: fresh.value,
      maxAge: VISITOR_MAX_AGE_SECONDS,
    },
  };
}

/** The current request's user agent, for the bot check. */
export async function requestUserAgent(): Promise<string | null> {
  const h = await headers();
  return h.get("user-agent");
}
