/**
 * Application-link verification.
 *
 * The application URL is the one field a user actually acts on, and nothing
 * checked it until now. A posting filled three weeks ago linked to a dead
 * page and looked identical to a live one.
 *
 * ## Why a 200 is not "verified"
 *
 * The naive check — fetch it, call it good on 2xx — is wrong in the most
 * common failure case. Expired postings on most ATS platforms do not 404.
 * They redirect to the company's careers index, or the site root, which
 * answers 200 cheerfully. Marking those verified would be worse than not
 * checking at all, because it would attach a confident green tick to a dead
 * link.
 *
 * So a check compares where it *landed* against where it was *pointed*, and
 * a redirect that drops to a generic page is reported as REDIRECTED rather
 * than OK.
 *
 * This module is pure: it decides a verdict from a URL and a fetch result.
 * The fetching and the persistence live in the worker.
 */

export type LinkStatus =
  | "PENDING"
  | "OK"
  | "REDIRECTED"
  | "DEAD"
  | "UNREACHABLE"
  | "BLOCKED";

export interface LinkVerdict {
  status: LinkStatus;
  httpStatus: number | null;
  finalUrl: string | null;
  /** One line, shown in the admin view and stored on the row. */
  note: string;
}

/**
 * Paths that mean "a listing index", not "a listing".
 *
 * Landing on one of these after following redirects is the signature of an
 * expired posting on every ATS platform integrated here.
 */
const GENERIC_PATHS = [
  "",
  "/",
  "/jobs",
  "/jobs/",
  "/careers",
  "/careers/",
  "/career",
  "/openings",
  "/positions",
  "/opportunities",
  "/search",
  "/en",
  "/en/",
];

/** Query-string markers that mean the posting was not found. */
const NOT_FOUND_MARKERS = /[?&](error|notfound|not_found|expired)=/i;

function normalisePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed.toLowerCase();
}

/**
 * How specific a URL's path is.
 *
 * A posting lives at something like `/vercel/jobs/5752956004`; an index
 * lives at `/jobs`. Counting non-empty segments separates them without
 * needing to know each platform's URL scheme.
 */
function pathDepth(url: URL): number {
  return url.pathname.split("/").filter(Boolean).length;
}

function isGeneric(url: URL): boolean {
  return GENERIC_PATHS.includes(normalisePath(url.pathname));
}

/**
 * Decide a verdict from a completed fetch.
 *
 * `finalUrl` is where the redirect chain ended. `original` is what we
 * stored. Both are needed: the comparison is the whole point.
 */
export function classifyResponse(
  original: string,
  finalUrl: string,
  httpStatus: number,
): LinkVerdict {
  const base = { httpStatus, finalUrl };

  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 429) {
    return {
      ...base,
      status: "BLOCKED",
      note: `Refused with ${httpStatus}. Usually bot protection rather than a dead posting — we cannot tell either way, so neither is claimed.`,
    };
  }

  if (httpStatus >= 400) {
    return {
      ...base,
      status: "DEAD",
      note: `The posting returned ${httpStatus}.`,
    };
  }

  if (httpStatus < 200 || httpStatus >= 300) {
    return {
      ...base,
      status: "UNREACHABLE",
      note: `Unexpected status ${httpStatus}.`,
    };
  }

  let from: URL;
  let to: URL;
  try {
    from = new URL(original);
    to = new URL(finalUrl);
  } catch {
    return {
      ...base,
      status: "OK",
      note: "Reachable, but the URL could not be parsed for comparison.",
    };
  }

  if (NOT_FOUND_MARKERS.test(to.search)) {
    return {
      ...base,
      status: "REDIRECTED",
      note: `Landed on ${to.href}, which signals the posting was not found.`,
    };
  }

  // The signature of an expired posting: pointed at something specific,
  // ended up on an index that answers 200.
  if (pathDepth(from) > 1 && isGeneric(to)) {
    return {
      ...base,
      status: "REDIRECTED",
      note: `Redirected from a specific posting to ${to.href}, which is a listings index. The posting has probably been taken down.`,
    };
  }

  /**
   * Climbed to an ancestor of the original path.
   *
   * `/vercel/jobs/5752956004` landing on `/vercel` is the most common
   * expiry behaviour on every ATS here, and the one a generic-path list
   * cannot catch: `/vercel` is specific to a company, so it never looks
   * generic — it is simply the board index one level up.
   *
   * Requiring a strict prefix on the same host is what keeps this from
   * firing on an ordinary move to a different deep URL.
   */
  if (from.hostname === to.hostname && pathDepth(to) < pathDepth(from)) {
    const fromPath = normalisePath(from.pathname);
    const toPath = normalisePath(to.pathname);

    if (fromPath.startsWith(toPath === "/" ? "/" : `${toPath}/`)) {
      return {
        ...base,
        status: "REDIRECTED",
        note: `Redirected up from the posting to ${to.href}, its parent index. The posting has probably been taken down.`,
      };
    }
  }

  // Sent to a different site entirely, and shallowly — a parked domain or
  // an acquisition redirect.
  if (from.hostname !== to.hostname && pathDepth(to) === 0) {
    return {
      ...base,
      status: "REDIRECTED",
      note: `Redirected off ${from.hostname} to the root of ${to.hostname}.`,
    };
  }

  return {
    ...base,
    status: "OK",
    note:
      from.href === to.href
        ? "Reaches the posting directly."
        : `Reaches the posting via a redirect to ${to.href}.`,
  };
}

/** Verdict for a request that never completed. */
export function classifyFailure(error: unknown): LinkVerdict {
  const message = error instanceof Error ? error.message : String(error);

  const timedOut = /abort|timeout|timed out/i.test(message);

  return {
    status: "UNREACHABLE",
    httpStatus: null,
    finalUrl: null,
    note: timedOut
      ? "The request timed out. The host may be slow rather than down, so this is not reported as dead."
      : `Could not be reached: ${message.slice(0, 140)}`,
  };
}

/**
 * Whether a verdict should stop a user being sent to the link.
 *
 * Only the two that are genuinely known-bad. BLOCKED and UNREACHABLE mean
 * "we could not tell", and refusing to show a link on that basis would hide
 * working postings behind our own inability to check them.
 */
export function isBrokenVerdict(status: LinkStatus): boolean {
  return status === "DEAD" || status === "REDIRECTED";
}
