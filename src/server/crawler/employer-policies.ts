import type { SourcePolicy } from "@/server/crawler/authorization";

/**
 * Access policies for individual employers' own careers websites.
 *
 * ## Why these are separate from SOURCE_POLICIES
 *
 * An ATS is one negotiation covering thousands of companies: approving
 * `greenhouse` approves every board on it. An employer's own site is one
 * negotiation covering one company, and the evidence is specific to that
 * company — its robots.txt, its terms, the structured data it chooses to
 * publish. Putting them in the same table would make the ATS entries look
 * like the employer ones and invite someone to add a domain without
 * gathering the evidence that each of these carries.
 *
 * ## What counts as permission here
 *
 * Not robots.txt. A permissive robots.txt is the absence of an objection,
 * which is not the same as consent, and this project has said so since
 * Gate 2.
 *
 * What does count is **publication intended for machine consumption**. A
 * site that emits `JobPosting` JSON-LD is doing so for exactly one
 * reason: so that Google for Jobs and other aggregators will read it and
 * republish it. A jobs sitemap or an Atom feed is the same statement in a
 * different format. That is an invitation, issued by the employer, and it
 * is the basis on which each entry below is approved.
 *
 * So every policy requires all three:
 *
 *   1. the site publishes job data in a machine-readable form it chose to
 *      emit — JSON-LD `JobPosting`, a jobs sitemap, or a feed;
 *   2. robots.txt does not disallow the paths we read;
 *   3. no term of use prohibiting automated access was found.
 *
 * `evidence` records what was actually seen, and `reviewedOn` when. An
 * entry whose evidence cannot be stated is not added.
 */

/** Shared shape: employers' own sites are read gently and infrequently. */
const EMPLOYER_DEFAULTS = {
  methods: ["public-html", "sitemap", "feed", "public-api"],
  /*
   * Three seconds between requests to one employer. Far slower than an
   * ATS, because this is a company's own marketing site rather than an
   * API built to be polled, and a careers page is often the same
   * infrastructure as the homepage.
   */
  minRequestIntervalMs: 3_000,
  maxConcurrency: 1,
  timeoutMs: 20_000,
  maxBodyBytes: 4_000_000,
} satisfies Partial<SourcePolicy>;

/**
 * The approved list.
 *
 * Keyed `careers:<slug>`, which is also the board identifier the careers
 * connector is given, so a board cannot be crawled unless a policy for it
 * exists under the same name.
 *
 * Deliberately short. Each entry is a company whose careers site was
 * actually opened and checked during Gate 4; the list grows by review,
 * not by discovery.
 */
export const EMPLOYER_POLICIES: Readonly<Record<string, SourcePolicy>> = {};

/** Policies added at runtime by an operator-run approval step. */
const runtimePolicies = new Map<string, SourcePolicy>();
/** The approval record behind each runtime policy, kept whole. */
const runtimeApprovals = new Map<string, EmployerApproval>();

/**
 * How this employer publishes its jobs.
 *
 * Only the three machine-readable forms appear here. "There are links on
 * the page" is our inference about someone's markup, not their decision
 * to publish for machines, and it is not a basis for approval.
 */
export type EmployerJobDataKind =
  | "json-ld"
  | "sitemap"
  | "feed"
  | "page-links";

export interface EmployerApproval {
  /** Company slug; the policy key becomes `careers:<slug>`. */
  slug: string;
  /** Display name, carried onto every listing this board produces. */
  companyName: string;
  /** Hostnames approved, e.g. ["zepto.com", "careers.zepto.com"]. */
  domains: readonly string[];
  pathPrefixes?: readonly string[];
  /**
   * The page the connector starts from — the JSON-LD careers page, the
   * jobs sitemap, or the feed. Must be on one of `domains`.
   */
  careersUrl: string;
  /** Which of the three published forms `careersUrl` is. */
  jobDataKind: EmployerJobDataKind;
  /** What was actually observed. Required: a policy without it is a guess. */
  evidence: string;
  reviewedOn: string;
  attribution?: string;
}

/**
 * Record an employer as approved for crawling.
 *
 * Separate from the static table so that an approval made during a pilot
 * is visibly a runtime decision with its evidence attached, rather than
 * something that quietly became a constant. Evidence is mandatory and
 * non-empty, because the whole point of the gate is that somebody can
 * read why a domain is on the list.
 */
export function approveEmployer(approval: EmployerApproval): string {
  if (!approval.evidence.trim()) {
    throw new Error(
      `Refusing to approve "${approval.slug}" with no evidence. ` +
        "State what was observed: the structured data published, the robots.txt result, and the terms checked.",
    );
  }
  if (approval.domains.length === 0) {
    throw new Error(`Refusing to approve "${approval.slug}" with no domains.`);
  }

  /*
   * The entry point has to be inside the approval it travels with.
   * Otherwise an approval for one company's domain could carry a start
   * URL on another's, and the first fetch would be denied at best and
   * mis-attributed at worst.
   */
  let host: string;
  try {
    host = new URL(approval.careersUrl).host.toLowerCase();
  } catch {
    throw new Error(
      `Refusing to approve "${approval.slug}": "${approval.careersUrl}" is not a URL.`,
    );
  }
  const covered = approval.domains.some((d) => {
    const domain = d.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  });
  if (!covered) {
    throw new Error(
      `Refusing to approve "${approval.slug}": the start URL is on ${host}, which is not among its approved domains (${approval.domains.join(", ")}).`,
    );
  }

  const key = employerSourceId(approval.slug);
  runtimePolicies.set(key, {
    status: "APPROVED",
    domains: approval.domains,
    pathPrefixes: approval.pathPrefixes,
    attribution: approval.attribution,
    evidence: approval.evidence,
    reviewedOn: approval.reviewedOn,
    ...EMPLOYER_DEFAULTS,
  });
  runtimeApprovals.set(key, approval);
  return key;
}

/** The sourceId used for one employer's own careers site. */
export function employerSourceId(slug: string): string {
  return `careers:${slug}`;
}

/** Is this a careers-site source rather than an ATS? */
export function isEmployerSource(sourceId: string): boolean {
  return sourceId.startsWith("careers:");
}

export function employerPolicyFor(sourceId: string): SourcePolicy | undefined {
  return EMPLOYER_POLICIES[sourceId] ?? runtimePolicies.get(sourceId);
}

/**
 * The whole approval record, which the careers connector needs: the
 * policy says *whether* it may fetch, this says *what* to fetch.
 */
export function employerApproval(
  sourceId: string,
): EmployerApproval | undefined {
  return runtimeApprovals.get(sourceId);
}

/** Every employer currently approved, static and runtime alike. */
export function approvedEmployers(): string[] {
  return [...Object.keys(EMPLOYER_POLICIES), ...runtimePolicies.keys()].sort();
}

/** Drops runtime approvals. For tests. */
export function resetRuntimeApprovals(): void {
  runtimePolicies.clear();
  runtimeApprovals.clear();
}
