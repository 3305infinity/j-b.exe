import "server-only";

import dns from "node:dns";
import http from "node:http";
import https from "node:https";

import {
  BlockedAddressError,
  assertFetchableUrl,
  isPublicAddress,
} from "@/server/net/ip-rules";

/**
 * An HTTP client for URLs we did not choose.
 *
 * Anywhere the application fetches a URL that came from outside — a careers
 * page submitted to ATS discovery, an application link stored on a listing
 * — it is doing so from inside the deployment's network, where Redis,
 * Postgres and the cloud metadata service all live. `fetch` will happily go
 * there. This will not.
 *
 * ## Why not global fetch with a hostname check
 *
 * Because of DNS rebinding. A check like "resolve the host, make sure it is
 * public, then call fetch" has a gap between the two: the attacker's DNS
 * server answers the first query with a public address and the second with
 * 127.0.0.1, and fetch does its own resolution. The check passes and the
 * connection still goes to loopback.
 *
 * The fix is to make the validation and the connection the same act. Node's
 * `lookup` option is the hook for that: whatever address the callback hands
 * back is the address the socket connects to, with no second resolution. So
 * the guard lives inside the resolver, and there is no window to rebind in.
 *
 * ## What else it does
 *
 *   * follows redirects by hand, revalidating every hop — an open redirect
 *     on a public site is otherwise a free pass to anywhere internal
 *   * caps the response body, so a URL that streams forever cannot exhaust
 *     memory
 *   * puts a deadline on the whole exchange including the body, which
 *     `AbortController` around `fetch` does not do once headers arrive
 *
 * Built on `node:https` rather than a library because that is where the
 * `lookup` hook is, and because it adds no dependency.
 */

export interface SafeFetchOptions {
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  /** Deadline for the whole exchange, headers and body together. */
  timeoutMs?: number;
  /** Bytes of body to read before giving up on it. */
  maxBytes?: number;
  maxRedirects?: number;
  /** Set false to treat a redirect as the final answer (link checking). */
  followRedirects?: boolean;
}

export interface SafeResponse {
  status: number;
  /** Where the response actually came from, after redirects. */
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  /** True when the body was cut short at `maxBytes`. */
  truncated: boolean;
  /** Every URL in the redirect chain, starting with the one requested. */
  chain: string[];
}

const DEFAULTS = {
  timeoutMs: 15_000,
  maxBytes: 2 * 1024 * 1024,
  maxRedirects: 5,
};

/**
 * A `lookup` that refuses to resolve to anywhere internal.
 *
 * Signature matches `dns.lookup` because that is what Node calls it with.
 * `all: true` is handled as well as the single-address form: if a host has
 * several addresses and *any* of them is internal, the whole host is
 * refused rather than quietly connecting to one of the others — a host
 * that answers with both a public and a loopback address is doing so for
 * a reason.
 */
function guardedLookup(
  hostname: string,
  options: dns.LookupOneOptions | dns.LookupAllOptions | number,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  callback: (...args: any[]) => void,
): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dns.lookup(hostname, options as any, (error, address, family) => {
    if (error) return callback(error);

    const addresses = Array.isArray(address)
      ? address.map((entry) => entry.address)
      : [address as unknown as string];

    const blocked = addresses.find((entry) => !isPublicAddress(entry));
    if (blocked) {
      return callback(
        new BlockedAddressError(
          `${hostname} resolves to ${blocked}, which is not a public address`,
          hostname,
        ),
      );
    }

    callback(null, address, family);
  });
}

/** One request, no redirect handling. */
function once(
  url: URL,
  options: Required<Pick<SafeFetchOptions, "method" | "timeoutMs" | "maxBytes">> & {
    headers: Record<string, string>;
  },
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  location: string | null;
  body: string;
  truncated: boolean;
}> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;

    const request = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: options.method,
        headers: { host: url.host, ...options.headers },
        lookup: guardedLookup,
        // Redirects are followed by the caller so each hop is revalidated.
        // Node does not follow them here in any case.
        timeout: options.timeoutMs,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;

        response.on("data", (chunk: Buffer) => {
          if (truncated) return;
          size += chunk.length;
          if (size > options.maxBytes) {
            truncated = true;
            // Stop reading, but let the request settle rather than leaving
            // a half-read socket in the pool.
            chunks.push(chunk.subarray(0, chunk.length - (size - options.maxBytes)));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });

        const done = () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            location: response.headers.location ?? null,
            body: Buffer.concat(chunks).toString("utf8"),
            truncated,
          });

        response.on("end", done);
        // `destroy` after the cap fires 'close' without 'end'; that is a
        // complete answer as far as we are concerned.
        response.on("close", done);
        response.on("error", reject);
      },
    );

    /*
     * One deadline for everything.
     *
     * `request.timeout` only covers inactivity on the socket, so a server
     * that dribbles one byte every second keeps it alive indefinitely.
     * This timer does not care how busy the socket looks.
     */
    const deadline = setTimeout(() => {
      request.destroy(
        new Error(`Timed out after ${options.timeoutMs}ms: ${url.href}`),
      );
    }, options.timeoutMs);

    request.on("timeout", () => {
      request.destroy(new Error(`Socket idle timeout: ${url.href}`));
    });
    request.on("error", reject);
    request.on("close", () => clearTimeout(deadline));

    request.end();
  });
}

/**
 * Fetch a URL that came from outside, safely.
 *
 * Throws `BlockedAddressError` when the URL, or anywhere it redirects to,
 * is not a public http(s) destination. Callers should treat that as "this
 * URL is not usable", not as a transient failure to retry.
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeResponse> {
  const {
    method = "GET",
    headers = {},
    timeoutMs = DEFAULTS.timeoutMs,
    maxBytes = DEFAULTS.maxBytes,
    maxRedirects = DEFAULTS.maxRedirects,
    followRedirects = true,
  } = options;

  const chain: string[] = [];
  let current = assertFetchableUrl(rawUrl);
  const startedAt = Date.now();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    chain.push(current.href);

    // The deadline is for the whole chain, not per hop: five redirects at
    // fifteen seconds each is seventy-five seconds of held connection.
    const remaining = timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      throw new Error(`Timed out after ${timeoutMs}ms following ${rawUrl}`);
    }

    const response = await once(current, {
      method,
      timeoutMs: remaining,
      maxBytes,
      headers,
    });

    const isRedirect =
      response.status >= 300 &&
      response.status < 400 &&
      response.location !== null;

    if (!isRedirect || !followRedirects) {
      return {
        status: response.status,
        url: current.href,
        headers: response.headers,
        body: response.body,
        truncated: response.truncated,
        chain,
      };
    }

    /*
     * The hop that matters.
     *
     * A redirect target is as untrusted as the original URL — more so,
     * because a public site with an open redirect is a laundering service
     * for exactly this. Resolving it relative to the current URL and
     * sending it back through `assertFetchableUrl` means hop five gets the
     * same scrutiny as hop zero, and the `lookup` guard runs again on the
     * new host.
     */
    const next = new URL(response.location!, current.href);
    current = assertFetchableUrl(next.href);
  }

  throw new BlockedAddressError(
    `More than ${maxRedirects} redirects from ${rawUrl}`,
    rawUrl,
  );
}

export { BlockedAddressError } from "@/server/net/ip-rules";
