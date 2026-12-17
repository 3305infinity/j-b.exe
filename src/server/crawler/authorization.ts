import { employerPolicyFor } from "@/server/crawler/employer-policies";
import { assertFetchableUrl, BlockedAddressError } from "@/server/net/ip-rules";

/**
 * The authorization gate every crawler fetch passes through.
 *
 * ## Why a token rather than a convention
 *
 * "All fetches must go through the gate" is the kind of rule that holds
 * until someone adds a connector in a hurry. So the gate does not merely
 * advise — it mints a `FetchGrant`, and the fetcher accepts nothing else.
 * The brand on that grant is a module-private symbol, so a grant cannot be
 * constructed anywhere but here, and no object literal will satisfy the
 * type. Bypassing the gate therefore means editing this file, which is a
 * reviewable act rather than an oversight.
 *
 * ## What it decides, and what it deliberately does not
 *
 * The gate answers one question: may this source fetch this URL, right
 * now, by this method? It checks the policy we hold for the source, then
 * hands the URL to `assertFetchableUrl`, which is the existing, tested
 * SSRF guard — private ranges, loopback, link-local, cloud metadata,
 * non-HTTP schemes, embedded credentials and odd ports are its business
 * and are not re-implemented here.
 *
 * What the gate does *not* do is read robots.txt and call the answer
 * permission. A permissive robots.txt is a crawl directive from a web
 * server; it is not a licence, and several sources in this project have a
 * welcoming robots.txt and terms that forbid ingestion outright. Policy
 * here is a human decision with evidence attached, recorded in
 * `SOURCE_POLICIES`, and robots.txt is consulted separately as an
 * additional restriction — never as a grant.
 *
 * Unknown sources are denied. That is the whole point of a default.
 */

/** How a source is permitted to be read. */
export type AccessMethod =
  | "public-api"
  | "public-html"
  | "feed"
  | "sitemap"
  | "licensed-feed";

export type AuthorizationStatus =
  | "APPROVED"
  | "AUTHORIZATION_PENDING"
  | "BLOCKED";

export interface SourcePolicy {
  status: AuthorizationStatus;
  /**
   * Hostnames this source may be fetched from. A host matches if it is
   * exactly one of these or a subdomain of one — `evil-greenhouse.io`
   * does not match `greenhouse.io`, because the comparison is made on a
   * dot boundary rather than with `endsWith`.
   */
  domains: readonly string[];
  /** When set, the path must start with one of these. */
  pathPrefixes?: readonly string[];
  methods: readonly AccessMethod[];
  /** Stated when the source requires credit as a condition of access. */
  attribution?: string;
  minRequestIntervalMs: number;
  maxConcurrency: number;
  timeoutMs: number;
  maxBodyBytes: number;
  /** When the policy was last reviewed against the source's own terms. */
  reviewedOn: string;
  /** What that review was based on. */
  evidence: string;
  /** Set to take a source out of service without altering its policy. */
  disabled?: boolean;
}

export type DenialReason =
  | "unknown-source"
  | "not-authorized"
  | "disabled"
  | "domain-not-approved"
  | "path-not-approved"
  | "method-not-approved"
  | "unsafe-url";

export class AuthorizationError extends Error {
  constructor(
    readonly reason: DenialReason,
    readonly sourceId: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthorizationError";
  }
}

/**
 * The brand. Private to this module, so only `authorize` can mint one.
 */
const GRANT = Symbol("crawler.fetch-grant");

export interface FetchGrant {
  readonly [GRANT]: true;
  readonly url: URL;
  readonly sourceId: string;
  readonly method: AccessMethod;
  readonly policy: SourcePolicy;
}

const DEFAULTS = {
  minRequestIntervalMs: 2000,
  maxConcurrency: 1,
  timeoutMs: 20_000,
  maxBodyBytes: 10 * 1024 * 1024,
} as const;

/**
 * Per-source access policy.
 *
 * Every entry records when it was reviewed and on what evidence, because
 * "is this allowed" is a question that has to be answerable later, by
 * somebody who was not in the room. Sources absent from this table are
 * denied — adding a connector is not the same as being allowed to fetch.
 */
export const SOURCE_POLICIES: Readonly<Record<string, SourcePolicy>> = {
  greenhouse: {
    status: "APPROVED",
    domains: ["boards-api.greenhouse.io", "job-boards.greenhouse.io", "boards.greenhouse.io"],
    methods: ["public-api"],
    minRequestIntervalMs: 1000,
    maxConcurrency: 2,
    timeoutMs: 20_000,
    maxBodyBytes: 25 * 1024 * 1024,
    reviewedOn: "2026-12-16",
    evidence:
      "Greenhouse publishes an unauthenticated job board API intended for employers to syndicate their own listings.",
  },
  lever: {
    status: "APPROVED",
    domains: ["api.lever.co", "jobs.lever.co"],
    methods: ["public-api"],
    minRequestIntervalMs: 1000,
    maxConcurrency: 2,
    timeoutMs: 20_000,
    maxBodyBytes: 25 * 1024 * 1024,
    reviewedOn: "2026-12-16",
    evidence: "Lever's postings API is public and documented for board syndication.",
  },
  ashby: {
    status: "APPROVED",
    domains: ["api.ashbyhq.com", "jobs.ashbyhq.com"],
    methods: ["public-api"],
    minRequestIntervalMs: 1000,
    maxConcurrency: 2,
    timeoutMs: 20_000,
    maxBodyBytes: 25 * 1024 * 1024,
    reviewedOn: "2026-12-16",
    evidence: "Ashby's job board posting API is public.",
  },
  smartrecruiters: {
    status: "APPROVED",
    domains: ["api.smartrecruiters.com", "jobs.smartrecruiters.com"],
    methods: ["public-api"],
    minRequestIntervalMs: 1000,
    maxConcurrency: 2,
    timeoutMs: 20_000,
    maxBodyBytes: 25 * 1024 * 1024,
    reviewedOn: "2026-12-16",
    evidence: "SmartRecruiters' posting API is public and documented.",
  },
  workable: {
    status: "APPROVED",
    domains: ["apply.workable.com"],
    methods: ["public-api"],
    minRequestIntervalMs: 1500,
    maxConcurrency: 1,
    timeoutMs: 20_000,
    maxBodyBytes: 25 * 1024 * 1024,
    reviewedOn: "2026-12-16",
    evidence: "Workable's account widget API is public.",
  },
  recruitee: {
    status: "APPROVED",
    domains: ["recruitee.com"],
    methods: ["public-api"],
    minRequestIntervalMs: 1500,
    maxConcurrency: 1,
    timeoutMs: 20_000,
    maxBodyBytes: 25 * 1024 * 1024,
    reviewedOn: "2026-12-16",
    evidence: "Recruitee exposes a public careers-site API per company subdomain.",
  },
  nsp: {
    status: "APPROVED",
    domains: ["scholarships.gov.in"],
    methods: ["public-html"],
    attribution:
      "Credit the National Scholarship Portal and link back; its copyright policy permits reference with acknowledgement but not reproduction.",
    minRequestIntervalMs: 5000,
    maxConcurrency: 1,
    timeoutMs: 30_000,
    maxBodyBytes: 10 * 1024 * 1024,
    reviewedOn: "2026-12-15",
    evidence:
      "NSP copyright policy permits referring to content with acknowledgement. No robots.txt on the host (404). Government portal: deliberately slow.",
  },
  fssai: {
    status: "APPROVED",
    domains: ["sites.fssai.gov.in", "fssai.gov.in"],
    pathPrefixes: ["/internship"],
    methods: ["public-api", "public-html"],
    minRequestIntervalMs: 3000,
    maxConcurrency: 1,
    timeoutMs: 30_000,
    maxBodyBytes: 10 * 1024 * 1024,
    reviewedOn: "2026-12-15",
    evidence:
      "Public metadata endpoint behind FSSAI's own internship portal, read as the portal itself does. fssai.gov.in robots.txt disallows only /search.php and ?cx=. The CAPTCHA-protected application flow is out of scope and the path prefix keeps it so.",
  },
  remoteok: {
    status: "APPROVED",
    domains: ["remoteok.com", "remoteok.io"],
    methods: ["public-api"],
    attribution:
      "Credit Remote OK and link back to the Remote OK URL with a followed link. Their terms make this a condition of API access.",
    minRequestIntervalMs: 2000,
    maxConcurrency: 1,
    timeoutMs: 20_000,
    maxBodyBytes: 10 * 1024 * 1024,
    reviewedOn: "2026-12-15",
    evidence: "Terms carried in the feed's own first element.",
  },
  hackclub: {
    status: "APPROVED",
    domains: ["hackathons.hackclub.com"],
    methods: ["public-api"],
    attribution: "Credit the Hack Club hackathons directory.",
    minRequestIntervalMs: 2000,
    maxConcurrency: 1,
    timeoutMs: 20_000,
    maxBodyBytes: 10 * 1024 * 1024,
    reviewedOn: "2026-12-15",
    evidence: "Documented public API, no key.",
  },

  /* --------------------------------------------------------------- *
   * Prepared but not authorized. Connectors may exist; fetches do not.
   * --------------------------------------------------------------- */

  freshersworld: {
    status: "BLOCKED",
    domains: ["freshersworld.com"],
    methods: [],
    minRequestIntervalMs: DEFAULTS.minRequestIntervalMs,
    maxConcurrency: 0,
    timeoutMs: DEFAULTS.timeoutMs,
    maxBodyBytes: DEFAULTS.maxBodyBytes,
    reviewedOn: "2026-12-15",
    evidence:
      "Terms of Use forbid introducing automated agents to strip or mine data, and forbid reproducing Content, which the agreement defines to include Jobs. robots.txt is permissive and irrelevant to that.",
  },
  internshala: {
    status: "BLOCKED",
    domains: ["internshala.com"],
    methods: [],
    minRequestIntervalMs: DEFAULTS.minRequestIntervalMs,
    maxConcurrency: 0,
    timeoutMs: DEFAULTS.timeoutMs,
    maxBodyBytes: DEFAULTS.maxBodyBytes,
    reviewedOn: "2026-12-15",
    evidence: "Terms require a commercial agreement for listing reuse.",
  },
  naukri: {
    status: "BLOCKED",
    domains: ["naukri.com"],
    methods: [],
    minRequestIntervalMs: DEFAULTS.minRequestIntervalMs,
    maxConcurrency: 0,
    timeoutMs: DEFAULTS.timeoutMs,
    maxBodyBytes: DEFAULTS.maxBodyBytes,
    reviewedOn: "2026-12-15",
    evidence: "Licence-gated; no public feed.",
  },
  hackerrank: {
    status: "BLOCKED",
    domains: ["hackerrank.com"],
    methods: [],
    minRequestIntervalMs: DEFAULTS.minRequestIntervalMs,
    maxConcurrency: 0,
    timeoutMs: DEFAULTS.timeoutMs,
    maxBodyBytes: DEFAULTS.maxBodyBytes,
    reviewedOn: "2026-12-15",
    evidence: "robots.txt forbids the contest paths that carry the listings.",
  },
  serpapi: {
    status: "AUTHORIZATION_PENDING",
    domains: ["serpapi.com"],
    methods: ["public-api"],
    minRequestIntervalMs: 2000,
    maxConcurrency: 1,
    timeoutMs: DEFAULTS.timeoutMs,
    maxBodyBytes: DEFAULTS.maxBodyBytes,
    reviewedOn: "2026-12-15",
    evidence:
      "Usable on the operator's own key. Pending until SERPAPI_KEY is configured; the key is the authorization.",
  },
};

/** True when `host` is `domain` or a subdomain of it. */
export function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  const d = domain.toLowerCase().replace(/\.$/, "");
  return h === d || h.endsWith(`.${d}`);
}

export function policyFor(sourceId: string): SourcePolicy | undefined {
  /*
   * Employers' own careers sites are held in their own table: one policy
   * per company, each with its own evidence. The lookup falls through to
   * it, so `authorize` is unchanged and a careers domain with no recorded
   * policy is denied by exactly the same default as anything else.
   */
  return SOURCE_POLICIES[sourceId] ?? employerPolicyFor(sourceId);
}

/**
 * Decide whether `sourceId` may fetch `rawUrl` by `method`.
 *
 * Throws `AuthorizationError` on refusal — a denial is never a quiet
 * `null`, because a caller that ignores a null would turn a refusal into
 * an empty crawl, and an empty crawl is what closes listings.
 */
export function authorize(
  sourceId: string,
  rawUrl: string,
  method: AccessMethod,
): FetchGrant {
  const policy = policyFor(sourceId);

  // Deny by default: a source we hold no policy for is not authorized,
  // however harmless the URL looks.
  if (!policy) {
    throw new AuthorizationError(
      "unknown-source",
      sourceId,
      `No access policy is recorded for source "${sourceId}". Add one with evidence before fetching.`,
    );
  }

  if (policy.disabled) {
    throw new AuthorizationError(
      "disabled",
      sourceId,
      `Source "${sourceId}" is disabled.`,
    );
  }

  if (policy.status !== "APPROVED") {
    throw new AuthorizationError(
      "not-authorized",
      sourceId,
      `Source "${sourceId}" is ${policy.status}: ${policy.evidence}`,
    );
  }

  if (!policy.methods.includes(method)) {
    throw new AuthorizationError(
      "method-not-approved",
      sourceId,
      `Source "${sourceId}" is not approved for ${method} access (approved: ${policy.methods.join(", ") || "none"}).`,
    );
  }

  /*
   * SSRF and URL sanity last, but before any network use: delegated to
   * the existing guard so there is one implementation of it, already
   * covered by the ssrf suite.
   */
  let url: URL;
  try {
    url = assertFetchableUrl(rawUrl);
  } catch (error) {
    throw new AuthorizationError(
      "unsafe-url",
      sourceId,
      error instanceof BlockedAddressError
        ? error.message
        : `Unusable URL: ${rawUrl}`,
    );
  }

  if (!policy.domains.some((d) => hostMatches(url.hostname, d))) {
    throw new AuthorizationError(
      "domain-not-approved",
      sourceId,
      `${url.hostname} is not an approved domain for "${sourceId}" (approved: ${policy.domains.join(", ")}).`,
    );
  }

  if (policy.pathPrefixes?.length) {
    const ok = policy.pathPrefixes.some((p) => url.pathname.startsWith(p));
    if (!ok) {
      throw new AuthorizationError(
        "path-not-approved",
        sourceId,
        `${url.pathname} is outside the approved paths for "${sourceId}" (${policy.pathPrefixes.join(", ")}).`,
      );
    }
  }

  return { [GRANT]: true, url, sourceId, method, policy };
}

/** Non-throwing form, for reporting rather than fetching. */
export function checkAuthorization(
  sourceId: string,
  rawUrl: string,
  method: AccessMethod,
): { ok: true } | { ok: false; reason: DenialReason; message: string } {
  try {
    authorize(sourceId, rawUrl, method);
    return { ok: true };
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return { ok: false, reason: error.reason, message: error.message };
    }
    throw error;
  }
}

/** Used by the fetcher to re-authorize each redirect hop. */
export function regrant(grant: FetchGrant, location: string): FetchGrant {
  const next = new URL(location, grant.url).toString();
  return authorize(grant.sourceId, next, grant.method);
}

/** Readable summary for the dashboard. Never includes credentials. */
export function describePolicy(sourceId: string): string {
  const p = policyFor(sourceId);
  if (!p) return "No policy recorded — denied by default.";
  const bits = [
    p.status,
    `${p.domains.length} domain(s)`,
    p.methods.join("/") || "no method",
    `>=${p.minRequestIntervalMs}ms`,
    `reviewed ${p.reviewedOn}`,
  ];
  return bits.join(" · ");
}
