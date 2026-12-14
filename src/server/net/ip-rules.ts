/**
 * Which IP addresses we refuse to connect to.
 *
 * The threat is server-side request forgery: a URL we fetch on a user's
 * behalf that points inward instead of outward. The prizes are the cloud
 * metadata service (169.254.169.254, which on an unhardened instance hands
 * out IAM credentials), Redis and Postgres on localhost, and anything else
 * reachable from inside the deployment's network but not from the internet.
 *
 * Blocking by hostname is not enough, because the attacker controls DNS:
 * `evil.example` can resolve to 127.0.0.1. So the decision is made on the
 * resolved address, and the caller connects to that exact address — see
 * `safe-fetch`.
 *
 * No dependencies: this is pure arithmetic on an address string, so it can
 * be unit-tested without a network or a DNS server.
 */

/** Parse dotted-quad IPv4 into its 32-bit value, or null if not IPv4. */
function toIPv4(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;

  let value = 0;
  for (const part of parts) {
    // Reject "01", "+1", "0x7f" and anything else that is not a plain
    // decimal octet: several parsers disagree about those, and a
    // disagreement between our parser and the kernel's is the bug.
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inV4Range(value: number, cidr: string): boolean {
  const [base, bitsText] = cidr.split("/");
  const bits = Number(bitsText);
  const baseValue = toIPv4(base);
  if (baseValue === null) return false;
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) >>> 0 === (baseValue & mask) >>> 0;
}

/**
 * Everything that is not a public, routable destination.
 *
 * Wider than "private": multicast, reserved and documentation ranges are
 * blocked too. None of them is a job board, so there is no cost to
 * refusing them, and each one is a way to probe a network's shape.
 */
const BLOCKED_V4 = [
  "0.0.0.0/8", // "this host on this network"
  "10.0.0.0/8", // private
  "100.64.0.0/10", // carrier-grade NAT — includes Alibaba's metadata IP
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local — AWS/GCP/Azure metadata lives at .169.254
  "172.16.0.0/12", // private
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // documentation
  "192.88.99.0/24", // deprecated 6to4 relay anycast
  "192.168.0.0/16", // private
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // documentation
  "203.0.113.0/24", // documentation
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved, includes 255.255.255.255
];

/** Expand an IPv6 address to its eight 16-bit groups. */
function toIPv6Groups(address: string): number[] | null {
  // Strip a zone index: fe80::1%eth0
  const bare = address.split("%")[0];
  if (!bare.includes(":")) return null;

  const [head, tail] = bare.split("::");
  if (bare.indexOf("::") !== bare.lastIndexOf("::")) return null;

  const parse = (chunk: string): number[] | null => {
    if (!chunk) return [];
    const out: number[] = [];
    for (const group of chunk.split(":")) {
      if (group.includes(".")) {
        // Trailing IPv4 form, as in ::ffff:127.0.0.1
        const v4 = toIPv4(group);
        if (v4 === null) return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };

  const left = parse(head ?? "");
  if (left === null) return null;

  if (tail === undefined) return left.length === 8 ? left : null;

  const right = parse(tail);
  if (right === null) return null;

  const gap = 8 - left.length - right.length;
  if (gap < 0) return null;

  return [...left, ...new Array(gap).fill(0), ...right];
}

/**
 * The IPv4 address an IPv6 address really points at, if any.
 *
 * IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), NAT64
 * (64:ff9b::/96) and 6to4 (2002::/16) all carry a v4 address inside a v6
 * one. Checking only the v6 ranges would let `::ffff:169.254.169.254`
 * straight through to the metadata service.
 */
function embeddedV4(groups: number[]): number | null {
  const join = (hi: number, lo: number) => ((hi << 16) | lo) >>> 0;

  const isZeroPrefix = groups.slice(0, 5).every((g) => g === 0);
  if (isZeroPrefix && groups[5] === 0xffff) return join(groups[6], groups[7]);
  if (isZeroPrefix && groups[5] === 0) {
    const value = join(groups[6], groups[7]);
    // ::0 and ::1 are not embedded v4; they are handled as v6 below.
    return value > 1 ? value : null;
  }
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    return join(groups[6], groups[7]);
  }
  if (groups[0] === 0x2002) return join(groups[1], groups[2]);

  return null;
}

/**
 * `true` when it is safe to connect to this address from a server.
 *
 * Unparseable input is refused rather than allowed: an address we cannot
 * classify is one we cannot vouch for.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = toIPv4(address);
  if (v4 !== null) return !BLOCKED_V4.some((cidr) => inV4Range(v4, cidr));

  const groups = toIPv6Groups(address);
  if (groups === null) return false;

  const embedded = embeddedV4(groups);
  if (embedded !== null) {
    return !BLOCKED_V4.some((cidr) => inV4Range(embedded, cidr));
  }

  const [first] = groups;

  // ::  (unspecified) and ::1 (loopback)
  if (groups.every((g) => g === 0)) return false;
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return false;

  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  if (first === 0x0100) return false; // 100::/64 discard-only

  return true;
}

/** Ports we will connect to. Anything else is an internal service. */
export const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);

export class BlockedAddressError extends Error {
  constructor(
    message: string,
    public readonly url: string,
  ) {
    super(message);
    this.name = "BlockedAddressError";
  }
}

/**
 * Check a URL's shape before any DNS happens.
 *
 * Catches the cheap cases — a `file://` URL, a port that is obviously a
 * database, an embedded credential — so they never reach the resolver.
 * The address check still has to happen afterwards; this is the first of
 * two gates, not a substitute for the second.
 */
export function assertFetchableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedAddressError("Not a valid URL", raw);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedAddressError(
      `Only http and https are supported, not ${url.protocol}`,
      raw,
    );
  }

  if (url.username || url.password) {
    throw new BlockedAddressError(
      "URLs carrying credentials are not fetched",
      raw,
    );
  }

  const port = url.port
    ? Number(url.port)
    : url.protocol === "https:"
      ? 443
      : 80;

  if (!ALLOWED_PORTS.has(port)) {
    throw new BlockedAddressError(`Port ${port} is not allowed`, raw);
  }

  /*
   * A hostname that is already an IP address never reaches the resolver.
   *
   * Node skips DNS when the host parses as an IP literal, so the `lookup`
   * guard in `safe-fetch` — which is what makes rebinding impossible — is
   * simply not called for `http://169.254.169.254/`. Found by the test
   * suite: loopback by name was blocked while loopback by number was
   * connecting. The literal has to be judged here instead, which is also
   * the cheaper place, since there is nothing to resolve.
   */
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (isIpLiteral(literal) && !isPublicAddress(literal)) {
    throw new BlockedAddressError(
      `${literal} is not a public address`,
      raw,
    );
  }

  return url;
}

/** Whether a hostname is an IP address rather than a name to resolve. */
export function isIpLiteral(hostname: string): boolean {
  if (toIPv4(hostname) !== null) return true;
  return hostname.includes(":") && toIPv6Groups(hostname) !== null;
}
