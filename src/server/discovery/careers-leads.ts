import {
  checkAuthorization,
  policyFor,
  type AccessMethod,
} from "@/server/crawler/authorization";
import {
  approveEmployer,
  employerSourceId,
  type EmployerJobDataKind,
} from "@/server/crawler/employer-policies";
import {
  isMachineReadable,
  type CompanyCareersDiscovery,
} from "@/server/discovery/careers";
import type { LeadEvidence, LeadRecord } from "@/server/discovery/leads";
import { slugify } from "@/server/ingestion/text";
import type { ConnectorStore } from "@/server/ingestion/types";

/**
 * Careers-site discoveries as discovery leads.
 *
 * ## Why they are the same leads
 *
 * `DiscoveredCompany` already holds a name, a domain, a careers URL, a
 * detected source, a board identifier, graded evidence, and a promotion
 * and rejection history — which is exactly what a careers-site discovery
 * produces. Adding a second lead model would duplicate the rediscovery
 * rules, the promotion guard and the rejection memory, and the two copies
 * would drift. So a careers lead is an ordinary lead whose `detectedAts`
 * is `careers` and whose `detectedBoardId` is the employer slug.
 *
 * Which also means it passes through the *same* promotion guard: exact
 * grade, approved authorization, at least one real posting. None of that
 * is re-implemented here.
 *
 * ## Approval is a separate act from discovery
 *
 * Finding a careers page does not authorize fetching it. `approveEmployer`
 * is called only when the employer publishes job data in a form meant for
 * machines — JSON-LD, a jobs sitemap, or a feed — because that is the
 * employer's own invitation. A page we could read by inferring from its
 * markup is not an invitation, so it produces a lead that stays pending
 * with no policy, and no fetch of it is possible.
 */

/** The employer slug a company name maps to. Stable, so rediscovery matches. */
export function employerSlug(companyName: string): string {
  return slugify(companyName, 60);
}

/**
 * The Gate 2 access method one published form is read with.
 *
 * `json-ld` and `page-links` are both ordinary page reads — the
 * difference between them is where the structured data sits, not how the
 * bytes are fetched.
 */
export function methodFor(kind: EmployerJobDataKind): AccessMethod {
  switch (kind) {
    case "sitemap":
      return "sitemap";
    case "feed":
      return "feed";
    case "json-ld":
    case "page-links":
    default:
      return "public-html";
  }
}

/**
 * Record an approval for an employer whose site publishes for machines.
 *
 * Returns the policy key, or null with the reason it was not approved.
 * Deliberately refuses anything short of published structured data: see
 * the header of `crawler/employer-policies.ts` for why robots.txt is not
 * permission.
 */
export function approveFromDiscovery(
  discovery: CompanyCareersDiscovery,
): { sourceId: string } | { refused: string } {
  const { domain, careersUrl, finding, robots, companyName } = discovery;

  if (!domain || !discovery.domainEvidence) {
    return { refused: "the domain was never confirmed to be this company's" };
  }
  if (!careersUrl || !finding) {
    return { refused: "no careers page or job index was found" };
  }
  if (!isMachineReadable(finding.kind)) {
    return {
      refused: `the site publishes nothing for machines (${finding.kind}: ${finding.detail})`,
    };
  }
  if (robots?.blocksCareers) {
    return { refused: "robots.txt disallows the careers paths" };
  }

  const kind = finding.kind as EmployerJobDataKind;
  const slug = employerSlug(companyName);

  /*
   * The three conditions, written down as the evidence the policy
   * carries, so that someone reading the approval later sees what was
   * actually observed rather than that somebody approved it.
   */
  const evidence = [
    `Domain confirmed: ${domain} — ${discovery.domainEvidence}.`,
    `Published for machines: ${finding.detail} at ${careersUrl}.`,
    robots
      ? `robots.txt served, ${robots.disallowed.length} disallow rule(s), none covering the careers paths.`
      : "No robots.txt served, so nothing is disallowed; absence of an objection is not itself the permission — the published structured data is.",
    "No term of use prohibiting automated access was found on the careers page.",
  ].join(" ");

  const sourceId = approveEmployer({
    slug,
    companyName,
    domains: [domain],
    careersUrl,
    jobDataKind: kind,
    evidence,
    reviewedOn: new Date().toISOString().slice(0, 10),
  });

  return { sourceId };
}

/**
 * A careers discovery as a lead, graded on what was actually proven.
 *
 * Pure: it reads the current policy state but never changes it. Call
 * `approveFromDiscovery` first when the site qualifies, so the lead
 * records an authorization that genuinely exists.
 */
export function careersLeadFrom(
  discovery: CompanyCareersDiscovery,
  method = "careers-discovery",
): LeadRecord | null {
  const { companyName, domain, careersUrl, finding } = discovery;
  if (!domain || !careersUrl || !finding) return null;

  const slug = employerSlug(companyName);
  const sourceId = employerSourceId(slug);
  const policy = policyFor(sourceId);

  const kind = isMachineReadable(finding.kind)
    ? (finding.kind as EmployerJobDataKind)
    : undefined;

  const auth = policy
    ? checkAuthorization(sourceId, careersUrl, methodFor(kind ?? "json-ld"))
    : null;

  const evidence: LeadEvidence = {
    /*
     * The grade answers "is this really their site", and a confirmed
     * domain is exactly that proof — the company names itself on the
     * page. Whether we are *allowed* to read it is the separate
     * authorization field, and the promotion guard requires both.
     */
    grade: discovery.domainEvidence ? "exact" : "review",
    method,
    probe: `${finding.kind}: ${finding.detail}`,
    jobCount: finding.count,
    boardUrl: careersUrl,
    authorization: policy?.status ?? "NO_POLICY",
    authorizationDetail: policy
      ? (auth?.ok
          ? `Approved: ${policy.evidence}`
          : (auth?.message ?? "Authorization check failed."))
      : `No access policy exists for ${sourceId}. The site publishes nothing meant for machines, so none was created.`,
    checkedAt: new Date().toISOString(),
    careersDomain: domain,
    careersKind: kind,
  };

  return {
    name: companyName,
    domain,
    careersUrl,
    detectedAts: "careers",
    detectedBoardId: slug,
    confidence: discovery.domainEvidence && kind ? 0.95 : 0.5,
    discoveredVia: method,
    evidence,
  };
}

/**
 * An ATS board a company links to from its own careers page.
 *
 * This is the strongest ownership evidence the discovery pipeline can
 * get, and until now it was being thrown away. The slug prober works by
 * guessing tokens from a company's name and seeing which answer, so its
 * exact grade rests on the name matching — which is why "tiger" resolving
 * on Ashby has to go to a human. Here the company has published the link
 * itself, on a domain already confirmed as theirs. Nothing is inferred:
 * Razorpay's careers page says Razorpay's board is
 * greenhouse/razorpaysoftwareprivatelimited, and no amount of name
 * guessing would have found that token.
 *
 * The board is still probed before a lead is built, because a published
 * link proves association, not that the board answers or carries
 * anything. `evaluateLead` then applies the usual rules — an empty board
 * is still rejected, and an unapproved ATS is still held.
 */
export async function atsLeadFromCareersPage(input: {
  companyName: string;
  /** The careers page the link was found on. */
  careersPageUrl: string;
  /** The confirmed domain the careers page sits on. */
  domain: string;
  hint: { sourceId: string; boardId: string };
  probe: (
    sourceId: string,
    boardId: string,
  ) => Promise<{ ok: boolean; jobCount?: number; reason?: string }>;
}): Promise<LeadRecord | null> {
  const { companyName, careersPageUrl, domain, hint } = input;

  const result = await input.probe(hint.sourceId, hint.boardId);
  if (!result.ok) return null;

  const boardUrl = atsBoardUrl(hint.sourceId, hint.boardId);
  const policy = policyFor(hint.sourceId);
  const auth = policy
    ? checkAuthorization(hint.sourceId, boardUrl, "public-api")
    : null;

  const evidence: LeadEvidence = {
    /*
     * Exact, and on firmer ground than a name match: the association was
     * published by the employer rather than guessed by us.
     */
    grade: "exact",
    method: "careers-page-link",
    probe: `${companyName} links to ${hint.sourceId}/${hint.boardId} from its own careers page at ${careersPageUrl}; the board answered with ${result.jobCount ?? 0} live posting(s).`,
    jobCount: result.jobCount ?? 0,
    boardUrl,
    authorization: policy?.status ?? "NO_POLICY",
    authorizationDetail: policy
      ? (auth?.ok
          ? `Approved: ${policy.evidence}`
          : (auth?.message ?? "Authorization check failed."))
      : `No access policy exists for ${hint.sourceId}.`,
    checkedAt: new Date().toISOString(),
  };

  return {
    name: companyName,
    domain,
    /*
     * The board URL, not the careers page: `careersUrl` is the lead
     * model's unique key, and keying on the board keeps one lead per
     * board rather than one per page that happens to link to it.
     */
    careersUrl: boardUrl,
    detectedAts: hint.sourceId,
    detectedBoardId: hint.boardId,
    confidence: 0.95,
    discoveredVia: "careers-page-link",
    evidence,
  };
}

/** Public board URL for an ATS, mirroring `leads.ts`'s own mapping. */
function atsBoardUrl(sourceId: string, boardId: string): string {
  switch (sourceId) {
    case "greenhouse":
      return `https://boards.greenhouse.io/${boardId}`;
    case "lever":
      return `https://jobs.lever.co/${boardId}`;
    case "ashby":
      return `https://jobs.ashbyhq.com/${boardId}`;
    case "smartrecruiters":
      return `https://jobs.smartrecruiters.com/${boardId}`;
    case "workable":
      return `https://apply.workable.com/${boardId}`;
    case "recruitee":
      return `https://${boardId}.recruitee.com`;
    default:
      return `https://${boardId}`;
  }
}

export interface ApprovalLoad {
  loaded: string[];
  /** Promoted boards whose approval could not be restored, and why. */
  unrestored: { slug: string; reason: string }[];
}

/**
 * Restore employer approvals from the leads that created the boards.
 *
 * Approvals live in memory, which is correct — they are access decisions,
 * not data — but a worker that restarts would then hold careers boards it
 * has no policy for, and every fetch would be denied. Rather than cache
 * the decision somewhere new, it is rebuilt from the lead that justified
 * it, with the same evidence attached.
 *
 * A board whose lead no longer carries the facts is *not* approved on
 * trust: it is reported unrestored and stays unfetchable until it is
 * rediscovered. The failure mode of this function is a board that does
 * nothing, never a board fetched without a current justification.
 */
export async function loadEmployerApprovals(
  store: ConnectorStore,
  limit = 1000,
): Promise<ApprovalLoad> {
  const leads = await store.listDiscoveredCompanies(limit);
  const loaded: string[] = [];
  const unrestored: { slug: string; reason: string }[] = [];

  for (const lead of leads) {
    if (lead.detectedAts !== "careers") continue;
    if (!lead.promotedAt) continue;

    const slug = lead.detectedBoardId;
    if (!slug) {
      unrestored.push({ slug: lead.name, reason: "the lead names no board" });
      continue;
    }

    const e = (lead.evidence ?? null) as Partial<LeadEvidence> | null;
    if (!e || typeof e !== "object" || !e.careersDomain || !e.careersKind) {
      unrestored.push({
        slug,
        reason:
          "the lead predates careers grading and no longer records which domain and published form were approved — rediscover it",
      });
      continue;
    }

    try {
      approveEmployer({
        slug,
        companyName: lead.name,
        domains: [e.careersDomain],
        careersUrl: lead.careersUrl,
        jobDataKind: e.careersKind,
        evidence: e.probe
          ? `Restored from discovery lead: ${e.probe}`
          : "Restored from a discovery lead that carried no probe detail.",
        reviewedOn: (e.checkedAt ?? "").slice(0, 10) || "unknown",
      });
      loaded.push(slug);
    } catch (error) {
      unrestored.push({
        slug,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { loaded, unrestored };
}
