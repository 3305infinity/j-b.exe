"use client";

import { useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";

import { signOut, useSession } from "@/lib/auth-client";

/**
 * Who is signed in, and what to do when nobody is.
 *
 * `useSession` reads a short-lived signed cookie cache, so this is cheap and
 * does not hit the database on every render. It is **not** an authorisation
 * check: it decides what the UI offers, while every protected API route
 * independently validates the session server-side. A user who edits this
 * state in devtools gets a nicer-looking page and the same 401s.
 */
export function useAuth() {
  const { data, isPending, error, refetch } = useSession();

  return {
    user: data?.user ?? null,
    session: data?.session ?? null,
    isSignedIn: Boolean(data?.user),
    /** True only on the first resolve, so the UI can avoid a logged-out flash. */
    isLoading: isPending,
    error: error as Error | null | undefined,
    refetch,
  };
}

/**
 * Sign out, then clear every cached response.
 *
 * Without the cache purge the next user to sign in on this browser would see
 * the previous one's shortlist for a moment, served from SWR's store. That is
 * a privacy bug, not a rendering glitch.
 */
export function useSignOut() {
  const router = useRouter();
  const { mutate } = useSWRConfig();

  return useCallback(async () => {
    await signOut();
    await mutate(() => true, undefined, { revalidate: false });
    router.replace("/");
    router.refresh();
  }, [mutate, router]);
}

/**
 * Sends a signed-out visitor to login, remembering where they were.
 *
 * Used by Save and Track: pressing them while logged out should not lose the
 * job you were looking at. After signing in the user lands back on the same
 * page, with the same filters, and can press the button again.
 */
export function useRequireAuth() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { isSignedIn, isLoading } = useAuth();

  const redirectToLogin = useCallback(() => {
    const query = params.toString();
    const next = query ? `${pathname}?${query}` : pathname;
    router.push(`/login?next=${encodeURIComponent(next)}`);
  }, [router, pathname, params]);

  /**
   * Returns true when the caller may proceed. When it returns false it has
   * already started the redirect, so callers just bail out.
   */
  const ensureSignedIn = useCallback(() => {
    if (isSignedIn) return true;
    if (isLoading) return false;
    redirectToLogin();
    return false;
  }, [isSignedIn, isLoading, redirectToLogin]);

  return { isSignedIn, isLoading, ensureSignedIn, redirectToLogin };
}
