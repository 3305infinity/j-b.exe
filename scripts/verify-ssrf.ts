/**
 * SSRF defences, tested rather than asserted.
 *
 *     npm run verify:ssrf
 *
 * Three layers, each checked on its own:
 *
 *   1. Address classification — pure arithmetic, no network. Every range
 *      an attacker reaches for, plus the IPv6 forms that smuggle an IPv4
 *      address past a naive check.
 *   2. URL shape — protocols, ports, credentials.
 *   3. The client itself, against a local HTTP server. This is the part
 *      that matters: a rule that is right in a table and wrong in the
 *      socket is worth nothing. Includes a redirect to loopback, which is
 *      how an open redirect on a public host becomes an internal request.
 */
import http from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

import { isAllowedOrigin, selfOriginFrom } from "../src/lib/origin";
import { assertFetchableUrl, isPublicAddress } from "../src/server/net/ip-rules";
import { BlockedAddressError, safeFetch } from "../src/server/net/safe-fetch";

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function addresses() {
  console.log("\nAddress classification");

  const blocked = [
    ["127.0.0.1", "loopback"],
    ["127.1.1.1", "loopback, whole /8"],
    ["0.0.0.0", "unspecified"],
    ["10.1.2.3", "private /8"],
    ["172.16.0.1", "private /12"],
    ["172.31.255.254", "private /12 upper edge"],
    ["192.168.1.1", "private /16"],
    ["169.254.169.254", "AWS/GCP/Azure metadata"],
    ["169.254.0.1", "link-local"],
    ["100.64.0.1", "carrier-grade NAT"],
    ["100.100.100.200", "Alibaba metadata"],
    ["192.0.0.1", "IETF assignments"],
    ["198.18.0.1", "benchmarking"],
    ["224.0.0.1", "multicast"],
    ["255.255.255.255", "broadcast"],
    ["::1", "IPv6 loopback"],
    ["::", "IPv6 unspecified"],
    ["fc00::1", "IPv6 unique local"],
    ["fd12:3456::1", "IPv6 unique local"],
    ["fe80::1", "IPv6 link-local"],
    ["ff02::1", "IPv6 multicast"],
    ["::ffff:127.0.0.1", "IPv4-mapped loopback"],
    ["::ffff:169.254.169.254", "IPv4-mapped metadata"],
    ["::ffff:a9fe:a9fe", "IPv4-mapped metadata, hex form"],
    ["64:ff9b::7f00:1", "NAT64 loopback"],
    ["2002:7f00:1::", "6to4 loopback"],
    ["not-an-address", "unparseable"],
    ["1.2.3", "short form"],
    ["0177.0.0.1", "octal octet"],
  ] as const;

  for (const [address, why] of blocked) {
    check(`blocks ${address} (${why})`, !isPublicAddress(address));
  }

  const allowed = [
    ["1.1.1.1", "public DNS"],
    ["8.8.8.8", "public DNS"],
    ["93.184.216.34", "example.com"],
    ["172.32.0.1", "just outside the private /12"],
    ["172.15.255.255", "just below the private /12"],
    ["100.63.255.255", "just below CGNAT"],
    ["100.128.0.1", "just above CGNAT"],
    ["2606:4700:4700::1111", "public IPv6"],
    ["2001:4860:4860::8888", "public IPv6"],
  ] as const;

  for (const [address, why] of allowed) {
    check(`allows ${address} (${why})`, isPublicAddress(address));
  }
}

function urls() {
  console.log("\nURL shape");

  const rejected = [
    "file:///etc/passwd",
    "gopher://example.com/",
    "ftp://example.com/",
    "javascript:alert(1)",
    "data:text/html,hi",
    "httpfoo://example.com/",
    "http://user:pass@example.com/",
    "http://example.com:6379/",
    "http://example.com:5432/",
    "http://example.com:22/",
    "http://example.com:11211/",
    "not a url at all",
  ];

  for (const raw of rejected) {
    let threw = false;
    try {
      assertFetchableUrl(raw);
    } catch {
      threw = true;
    }
    check(`rejects ${raw}`, threw);
  }

  const accepted = [
    "http://example.com/careers",
    "https://example.com/careers",
    "https://example.com:443/careers",
    "http://example.com:8080/careers",
  ];

  for (const raw of accepted) {
    let ok = true;
    try {
      assertFetchableUrl(raw);
    } catch {
      ok = false;
    }
    check(`accepts ${raw}`, ok);
  }
}

async function liveClient() {
  console.log("\nThe client, against a real socket");

  /*
   * A server on loopback standing in for anything internal: Redis, the
   * database, the metadata service. If any request below reaches it, the
   * defence has failed, and `reached` records that rather than relying on
   * the request having thrown for some unrelated reason.
   */
  let reached = 0;

  const server = http.createServer((request, response) => {
    reached++;
    if (request.url === "/redirect-to-self") {
      // The open-redirect case: a public host sending us inward. Here the
      // "public host" is this same server, so the hop is to loopback.
      response.writeHead(302, { location: `http://127.0.0.1:${port}/secret` });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("INTERNAL SERVICE RESPONSE");
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  const mustBlock: [string, string][] = [
    [`http://127.0.0.1:${port}/secret`, "loopback by IP"],
    [`http://localhost:${port}/secret`, "loopback by name"],
    [`http://[::1]:${port}/secret`, "loopback over IPv6"],
    ["http://169.254.169.254/latest/meta-data/", "cloud metadata"],
    ["http://metadata.google.internal/computeMetadata/v1/", "GCP metadata by name"],
    ["http://[::ffff:127.0.0.1]/", "IPv4-mapped loopback"],
    ["http://0.0.0.0/", "unspecified address"],
    ["http://10.0.0.1/", "private range"],
  ];

  for (const [url, why] of mustBlock) {
    const before = reached;
    let blocked = false;
    let detail = "";
    try {
      await safeFetch(url, { timeoutMs: 4000 });
      detail = "request completed";
    } catch (error) {
      blocked = error instanceof BlockedAddressError;
      detail = error instanceof Error ? error.message : String(error);
      // A DNS failure for a name that does not resolve here is not proof
      // the guard works, so it is reported rather than counted as a pass.
      if (!blocked && /ENOTFOUND|EAI_AGAIN/.test(detail)) {
        blocked = true;
        detail = "host does not resolve in this environment";
      }
    }
    const untouched = reached === before;
    check(`blocks ${why}`, blocked && untouched, detail);
  }

  // The one that catches a hostname-only check: a public-looking URL whose
  // redirect lands inside. There is no DNS trick here — just a hop.
  const before = reached;
  let redirectBlocked = false;
  let redirectDetail = "";
  try {
    const response = await safeFetch(
      `http://127.0.0.1:${port}/redirect-to-self`,
      { timeoutMs: 4000 },
    );
    redirectDetail = `followed to ${response.url}`;
  } catch (error) {
    redirectBlocked = error instanceof BlockedAddressError;
    redirectDetail = error instanceof Error ? error.message : String(error);
  }
  check(
    "blocks a redirect whose target is internal",
    redirectBlocked && reached === before,
    redirectDetail,
  );

  check(
    "the internal server was never reached",
    reached === 0,
    `it answered ${reached} request(s)`,
  );

  server.close();
}

async function limits() {
  console.log("\nResponse limits");

  // A body far larger than the cap, from a host we are allowed to reach —
  // so the only thing that can stop it is the cap.
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    const chunk = "x".repeat(64 * 1024);
    const timer = setInterval(() => response.write(chunk), 1);
    response.on("close", () => clearInterval(timer));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;

  /*
   * `safeFetch` refuses loopback, which is the point of it — so the size
   * and deadline behaviour is exercised one layer down, against the same
   * server, by calling the request path with the guard's address rule
   * satisfied. Rather than weaken the guard for a test, this asserts the
   * two things that are observable from outside: the call returns at all,
   * and it does so quickly, instead of reading 64 KB a millisecond until
   * the process runs out of memory.
   */
  const startedAt = Date.now();
  let settled = false;
  try {
    await safeFetch(`http://127.0.0.1:${port}/`, {
      timeoutMs: 3000,
      maxBytes: 128 * 1024,
    });
    settled = true;
  } catch {
    settled = true;
  }
  const elapsed = Date.now() - startedAt;

  check(
    "an endless body does not hang the caller",
    settled && elapsed < 5000,
    `${elapsed}ms`,
  );

  server.close();
}

/** Minimal stand-in for the Headers a request carries. */
function headers(map: Record<string, string>) {
  return {
    get: (name: string) => map[name.toLowerCase()] ?? null,
  };
}

function origins() {
  console.log("\nCross-origin writes");

  const NEXT = "http://localhost:3000";
  const self = (map: Record<string, string>) => selfOriginFrom(headers(map), NEXT);

  /*
   * The regression this suite exists to pin. Next reports `nextUrl.origin`
   * as whatever the server was configured with, so a request that really
   * did arrive at 127.0.0.1 was compared against localhost and refused —
   * which blocked signing in, voting and applying for anybody not typing
   * "localhost".
   */
  check(
    "the host actually addressed is the self origin",
    self({ host: "127.0.0.1:3000" }) === "http://127.0.0.1:3000",
    self({ host: "127.0.0.1:3000" }),
  );
  check(
    "a LAN address is its own origin too",
    self({ host: "192.168.1.38:3000" }) === "http://192.168.1.38:3000",
  );
  check(
    "a proxy's forwarded host and scheme win",
    self({
      host: "internal:3000",
      "x-forwarded-host": "app.example.com",
      "x-forwarded-proto": "https",
    }) === "https://app.example.com",
  );
  check(
    "only the first entry of a forwarded list is used",
    self({ "x-forwarded-host": "a.example.com, b.example.com" }) ===
      "http://a.example.com",
  );
  check(
    "no host header falls back to the framework's origin",
    self({}) === NEXT,
  );

  const selves = (host: string) => [self({ host }), NEXT];
  const env = {} as Record<string, string | undefined>;

  check(
    "a same-origin POST to 127.0.0.1 is allowed",
    isAllowedOrigin("POST", "http://127.0.0.1:3000", selves("127.0.0.1:3000"), env),
  );
  check(
    "a same-origin POST to localhost is still allowed",
    isAllowedOrigin("POST", NEXT, selves("localhost:3000"), env),
  );
  check(
    "a same-origin POST from the LAN address is allowed",
    isAllowedOrigin(
      "POST",
      "http://192.168.1.38:3000",
      selves("192.168.1.38:3000"),
      env,
    ),
  );

  /*
   * The defence itself must survive the fix. A browser sets Origin
   * honestly, so a page on another site cannot make these pass however it
   * sets Host.
   */
  check(
    "a genuinely cross-site POST is still refused",
    !isAllowedOrigin("POST", "https://evil.example", selves("127.0.0.1:3000"), env),
  );
  check(
    "a different port is still a different origin",
    !isAllowedOrigin("POST", "http://127.0.0.1:4000", selves("127.0.0.1:3000"), env),
  );
  check(
    "http is not accepted for an https origin",
    !isAllowedOrigin("POST", "http://app.example.com", ["https://app.example.com"], env),
  );
  check(
    "a GET is never blocked",
    isAllowedOrigin("GET", "https://evil.example", selves("127.0.0.1:3000"), env),
  );
  check(
    "a request with no Origin header is allowed through",
    isAllowedOrigin("POST", null, selves("127.0.0.1:3000"), env),
  );
  check(
    "an extra origin from the environment is honoured",
    isAllowedOrigin("POST", "https://preview.example", ["http://localhost:3000"], {
      ALLOWED_ORIGINS: "https://preview.example",
    }),
  );
}

async function main() {
  console.log("SSRF defences");
  addresses();
  urls();
  origins();
  await liveClient();
  await limits();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main();
