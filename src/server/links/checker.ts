import "server-only";

import { getPrisma } from "@/server/db";
import { BlockedAddressError, safeFetch } from "@/server/net/safe-fetch";
import {
  classifyFailure,
  classifyResponse,
  type LinkVerdict,
} from "@/server/links/verify";

/**
 * Checks application links in the background.
 *
 * Never called from a request path. Verifying on render would fire an
 * outbound request per card per page view — hammering employers' sites with
 * our traffic and making Discover as slow as the slowest ATS. The UI reads
 * the stored verdict and nothing else.
 *
 * Politeness is deliberate and load-bearing here. We are fetching other
 * people's sites purely to check a link still works, which earns no
 * goodwill, so: one request at a time per host, a real timeout, HEAD before
 * GET, and a cap on how much of a body is read.
 */

/** Per-check ceiling. Slow hosts are reported unreachable, not waited on. */
const TIMEOUT_MS = 12_000;

/** Gap between requests to the same host. */
const HOST_INTERVAL_MS = 1_500;

const USER_AGENT =
  "JBFinderJobAggregator/0.1 (link check; +https://github.com/3305infinity/j-b.exe)";

const lastHitByHost = new Map<string, number>();

async function politeDelay(url: string): Promise<void> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return;
  }

  const last = lastHitByHost.get(host) ?? 0;
  const wait = last + HOST_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHitByHost.set(host, Date.now());
}

/**
 * Fetch once and report where it ended up.
 *
 * HEAD first: it answers the question without transferring a page. Plenty
 * of job boards reject HEAD with 405, so a GET follows — but the body is
 * dropped immediately, since only the status and final URL matter.
 */
async function probe(url: string): Promise<LinkVerdict> {
  await politeDelay(url);

  /*
   * Through `safeFetch`, not `fetch`.
   *
   * These URLs come off listings — supplied by a job board, or typed into
   * the admin form. Either way the application did not choose them, and
   * this code runs inside the deployment's network. `fetch` with
   * `redirect: "follow"` would have followed a board's open redirect to
   * `http://169.254.169.254/` and reported the result as a link status.
   *
   * `maxBytes` is small because nothing here reads the page: only the
   * status and the final URL matter. The body is capped rather than
   * cancelled, which also removes the previous hazard of a server that
   * sends headers promptly and then trickles a body forever — the old
   * timeout stopped applying the moment headers arrived.
   */
  try {
    let response = await safeFetch(url, {
      method: "HEAD",
      timeoutMs: TIMEOUT_MS,
      maxBytes: 16 * 1024,
      headers: { "user-agent": USER_AGENT },
    });

    // 405/501 mean "HEAD not supported here", not "link broken".
    if (response.status === 405 || response.status === 501) {
      response = await safeFetch(url, {
        method: "GET",
        timeoutMs: TIMEOUT_MS,
        maxBytes: 16 * 1024,
        headers: { "user-agent": USER_AGENT, accept: "text/html" },
      });
    }

    return classifyResponse(url, response.url || url, response.status);
  } catch (error) {
    /*
     * A refused address is a verdict, not an outage. Reporting it as
     * UNREACHABLE would put the listing in the retry queue forever; it is
     * the link that is wrong, and someone should look at it.
     */
    if (error instanceof BlockedAddressError) {
      return {
        status: "BLOCKED",
        httpStatus: null,
        finalUrl: null,
        note: error.message,
      };
    }
    return classifyFailure(error);
  }
}

export interface LinkCheckSummary {
  checked: number;
  ok: number;
  redirected: number;
  dead: number;
  unreachable: number;
  blocked: number;
}

/**
 * Checks a batch of listings, oldest-unchecked first.
 *
 * Each result is written as it completes, so an interrupted run keeps
 * everything it already established rather than starting over.
 */
export async function checkLinkBatch(
  limit = 50,
  opportunityIds?: string[],
): Promise<LinkCheckSummary> {
  const db = getPrisma();

  const rows = opportunityIds?.length
    ? await db.opportunity.findMany({
        where: { id: { in: opportunityIds } },
        select: { id: true, applicationUrl: true },
      })
    : await db.opportunity.findMany({
        where: {
          lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] as never[] },
          // Never checked first, then the longest ago.
          OR: [{ linkStatus: "PENDING" as never }, { linkCheckedAt: null }],
        },
        orderBy: { createdAt: "asc" },
        take: limit,
        select: { id: true, applicationUrl: true },
      });

  const summary: LinkCheckSummary = {
    checked: 0,
    ok: 0,
    redirected: 0,
    dead: 0,
    unreachable: 0,
    blocked: 0,
  };

  for (const row of rows) {
    const verdict = await probe(row.applicationUrl);

    await db.opportunity.update({
      where: { id: row.id },
      data: {
        linkStatus: verdict.status as never,
        linkCheckedAt: new Date(),
        linkHttpStatus: verdict.httpStatus,
        linkFinalUrl: verdict.finalUrl,
        linkNote: verdict.note,
      },
    });

    summary.checked++;
    if (verdict.status === "OK") summary.ok++;
    else if (verdict.status === "REDIRECTED") summary.redirected++;
    else if (verdict.status === "DEAD") summary.dead++;
    else if (verdict.status === "BLOCKED") summary.blocked++;
    else summary.unreachable++;
  }

  return summary;
}

/** Listings whose link has never been checked. */
export async function pendingLinkCount(): Promise<number> {
  return getPrisma().opportunity.count({
    where: {
      lifecycle: { in: ["NEW", "ACTIVE", "REOPENED"] as never[] },
      linkStatus: "PENDING" as never,
    },
  });
}
