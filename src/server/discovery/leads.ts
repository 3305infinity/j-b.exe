import {
  checkAuthorization,
  policyFor,
  type AuthorizationStatus,
} from "@/server/crawler/authorization";
import type { BoardCandidate, ProbeOutcome } from "@/server/ingestion/discovery/board-probe";

/**
 * Turning a probe result into a discovery lead, and deciding whether it
 * may be promoted.
 *
 * ## Why promotion needs its own gate
 *
 * The existing `promoteDiscoveredCompany` promotes any lead that carries
 * an ATS and a board identifier. That was fine when leads came from a
 * search API that had already found a real careers page. It is not fine
 * now that leads can come from *guessing* a board token from a company
 * name, because a guess that resolves is not a guess that is right:
 * `boards.greenhouse.io/zoho` answering 200 does not prove it belongs to
 * Zoho Corporation. Board tokens are first-come-first-served and short
 * names collide.
 *
 * So promotion requires two independent things to be true:
 *
 *   1. The match is **exact** — the board token is the company's own
 *      normalised name, not a shortened variant. Review-grade matches
 *      stay pending for a human, however confidently they answered.
 *   2. The destination is **authorized** under the Gate 2 policy for that
 *      ATS. A board nobody is allowed to fetch is not a board worth
 *      registering.
 *
 * Either one failing leaves the lead pending. Neither is inferable from
 * the other, which is why both are checked.
 */

export type MatchGrade = "exact" | "review" | "none";

export interface LeadEvidence {
  grade: MatchGrade;
  /** How the company was found in the first place. */
  method: string;
  /** What the probe actually observed. */
  probe: string;
  /** Live postings the board reported at probe time. */
  jobCount: number;
  /** The board URL the probe resolved to, for a human to open. */
  boardUrl?: string;
  authorization: AuthorizationStatus | "NO_POLICY";
  authorizationDetail: string;
  checkedAt: string;
  /** Set when a previous evaluation rejected this lead. */
  rejectedReason?: string;

  /*
   * Careers-site leads only.
   *
   * An ATS lead needs nothing but its board token: the connector already
   * knows where that ATS lives. An employer's own site has no such
   * convention, so the two facts the careers connector cannot derive —
   * which host was confirmed theirs, and which published form the start
   * URL is — travel with the lead. They are stored rather than held in
   * memory so that a restarted worker can restore the approval instead
   * of silently finding a board it is not allowed to fetch.
   */
  careersDomain?: string;
  careersKind?: "json-ld" | "sitemap" | "feed" | "page-links";
}

export interface LeadRecord {
  name: string;
  domain?: string;
  careersUrl: string;
  detectedAts: string;
  detectedBoardId: string;
  confidence: number;
  discoveredVia: string;
  evidence: LeadEvidence;
}

/**
 * What is standing in the way, when something is.
 *
 * The distinction matters because the blockers are not equally final. A
 * human reviewer can look at a board and confirm it really is the
 * company's — that settles `grade`. No reviewer can decide on this
 * project's behalf that an ATS we have no approved policy for may be
 * crawled; `authorization` is settled by adding a policy with evidence,
 * not by clicking approve.
 */
export type PromotionBlocker = "grade" | "authorization" | "evidence" | "empty";

export type PromotionDecision =
  | { action: "promote"; why: string; blocker?: never }
  | { action: "pending"; why: string; blocker: PromotionBlocker }
  | { action: "reject"; why: string; blocker: PromotionBlocker };

/** Promotion refused by the guard. Thrown by the store, never swallowed. */
export class PromotionBlockedError extends Error {
  constructor(
    readonly blocker: PromotionBlocker,
    message: string,
  ) {
    super(message);
    this.name = "PromotionBlockedError";
  }
}

/** Where a probed board actually lives, for the lead's careers URL. */
export function boardUrlFor(sourceId: string, boardId: string): string {
  const id = encodeURIComponent(boardId);
  switch (sourceId) {
    case "greenhouse":
      return `https://job-boards.greenhouse.io/${id}`;
    case "lever":
      return `https://jobs.lever.co/${id}`;
    case "ashby":
      return `https://jobs.ashbyhq.com/${id}`;
    case "smartrecruiters":
      return `https://jobs.smartrecruiters.com/${id}`;
    case "workable":
      return `https://apply.workable.com/${id}`;
    case "recruitee":
      return `https://${id}.recruitee.com`;
    default:
      return `https://example.invalid/${id}`;
  }
}

/** The API URL the connector would actually call, for the authorization check. */
function probeUrlFor(sourceId: string, boardId: string): string {
  const id = encodeURIComponent(boardId);
  switch (sourceId) {
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${id}/jobs`;
    case "lever":
      return `https://api.lever.co/v0/postings/${id}?mode=json`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${id}`;
    case "smartrecruiters":
      return `https://api.smartrecruiters.com/v1/companies/${id}/postings`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${id}`;
    case "recruitee":
      return `https://${id}.recruitee.com/api/offers/`;
    default:
      return boardUrlFor(sourceId, boardId);
  }
}

/**
 * Build a lead from a verified board candidate.
 *
 * `careersUrl` is the lead model's unique key, so it is the board's own
 * public URL — stable, and the thing a reviewer wants to click.
 */
export function leadFrom(
  candidate: BoardCandidate,
  method: string,
): LeadRecord {
  const boardUrl = boardUrlFor(candidate.sourceId, candidate.boardIdentifier);
  const auth = checkAuthorization(
    candidate.sourceId,
    probeUrlFor(candidate.sourceId, candidate.boardIdentifier),
    "public-api",
  );
  const policy = policyFor(candidate.sourceId);

  return {
    name: candidate.companyName,
    careersUrl: boardUrl,
    detectedAts: candidate.sourceId,
    detectedBoardId: candidate.boardIdentifier,
    /*
     * The probe's own confidence is not reused here. It reflects "did a
     * board answer", and the question that matters for promotion is "is
     * it the right company's board", which is the grade.
     */
    confidence: candidate.exact ? 0.95 : 0.5,
    discoveredVia: method,
    evidence: {
      grade: candidate.exact ? "exact" : "review",
      method,
      probe: candidate.evidence,
      jobCount: candidate.jobCount,
      boardUrl,
      authorization: policy?.status ?? "NO_POLICY",
      authorizationDetail: auth.ok ? "Approved for public-api access." : auth.message,
      checkedAt: new Date().toISOString(),
    },
  };
}

/** Every lead a probe outcome produced — accepted and review-grade alike. */
export function leadsFrom(outcome: ProbeOutcome, method: string): LeadRecord[] {
  const leads: LeadRecord[] = [];
  if (outcome.accepted) leads.push(leadFrom(outcome.accepted, method));
  for (const r of outcome.review) leads.push(leadFrom(r, method));
  return leads;
}

/**
 * May this lead be promoted to a registered board?
 *
 * Deliberately conservative. The cost of a wrong promotion is a board
 * that ingests another company's jobs under this company's name, which
 * is both wrong and hard to notice; the cost of a wrong hold is that a
 * human looks at it.
 */
export function evaluateLead(lead: LeadRecord): PromotionDecision {
  const { grade, authorization } = lead.evidence;

  if (grade === "none") {
    return {
      action: "reject",
      why: "No board matched this company.",
      blocker: "evidence",
    };
  }

  if (lead.evidence.jobCount <= 0) {
    /*
     * An empty board proves the token resolves, not that it belongs to
     * this company — and it would contribute nothing even if it did.
     */
    return {
      action: "reject",
      why: "The board answered but carried no live postings, so ownership is unproven.",
      blocker: "empty",
    };
  }

  if (authorization === "NO_POLICY") {
    return {
      action: "pending",
      why: `No Gate 2 access policy exists for "${lead.detectedAts}". Add one with evidence before promoting.`,
      blocker: "authorization",
    };
  }
  if (authorization !== "APPROVED") {
    return {
      action: "pending",
      why: `Access to ${lead.detectedAts} is ${authorization}: ${lead.evidence.authorizationDetail}`,
      blocker: "authorization",
    };
  }

  if (grade !== "exact") {
    /*
     * The attribution guard. A shortened name that resolves is exactly
     * the case that looks convincing and is most often wrong.
     */
    return {
      action: "pending",
      why: `Board "${lead.detectedBoardId}" was derived from a shortened form of "${lead.name}". A token that answers is not proof of ownership — needs review.`,
      blocker: "grade",
    };
  }

  /*
   * Say which kind of evidence earned the promotion, rather than
   * asserting a name match for every lead. A board the employer linked to
   * from its own careers page did not match on its name — Razorpay's is
   * "razorpaysoftwareprivatelimited", which no name-derived token would
   * ever produce — and recording that as a name match would misstate the
   * provenance of the strongest evidence this pipeline collects.
   */
  const basis =
    lead.evidence.method === "careers-page-link"
      ? "Linked from the employer's own careers page"
      : "Exact name match";

  return {
    action: "promote",
    why: `${basis}, on an approved ATS, ${lead.evidence.jobCount} live posting(s).`,
  };
}

/**
 * The same decision, taken against a lead row read back from the
 * database, where `evidence` is untyped JSON.
 *
 * This exists so the guard lives at the point of promotion rather than
 * only in the script that happens to call it. The store is what actually
 * registers a board; anything else — an admin action, a future job, a
 * one-off script — reaches promotion through it too, and all of them have
 * to clear the same bar.
 *
 * A lead with no structured evidence is held, not promoted: it predates
 * grading, so nothing is known about whether the board is really this
 * company's.
 */
export function promotionGuard(
  lead: {
    name: string;
    detectedAts?: string | null;
    detectedBoardId?: string | null;
    evidence?: unknown;
  },
): PromotionDecision {
  if (!lead.detectedAts || !lead.detectedBoardId) {
    return {
      action: "reject",
      why: "The lead has no ATS board to register.",
      blocker: "evidence",
    };
  }

  const evidence = lead.evidence;
  if (!evidence || typeof evidence !== "object") {
    return {
      action: "pending",
      why: "This lead carries no match evidence, so ownership of the board is unverified. Re-probe it before promoting.",
      blocker: "evidence",
    };
  }

  const e = evidence as Partial<LeadEvidence>;
  if (typeof e.grade !== "string" || typeof e.authorization !== "string") {
    return {
      action: "pending",
      why: "This lead's evidence predates match grading. Re-probe it before promoting.",
      blocker: "evidence",
    };
  }

  return evaluateLead({
    name: lead.name,
    careersUrl: e.boardUrl ?? "",
    detectedAts: lead.detectedAts,
    detectedBoardId: lead.detectedBoardId,
    confidence: 0,
    discoveredVia: e.method ?? "unknown",
    evidence: {
      grade: e.grade as MatchGrade,
      method: e.method ?? "unknown",
      probe: e.probe ?? "",
      jobCount: typeof e.jobCount === "number" ? e.jobCount : 0,
      boardUrl: e.boardUrl,
      authorization: e.authorization as AuthorizationStatus | "NO_POLICY",
      authorizationDetail: e.authorizationDetail ?? "",
      checkedAt: e.checkedAt ?? "",
    },
  });
}

/**
 * Should a lead we have seen before be re-evaluated?
 *
 * A rejected lead should not come back round on every sweep simply
 * because the sweep runs again — that is how a rejection list becomes
 * noise. It is reconsidered only when something has actually changed:
 * the grade improved, or the board now carries postings where it carried
 * none.
 */
export function shouldReconsider(
  previous: LeadEvidence | null,
  next: LeadEvidence,
): boolean {
  if (!previous) return true;
  if (previous.grade !== next.grade) return true;
  if (previous.authorization !== next.authorization) return true;
  if (previous.jobCount === 0 && next.jobCount > 0) return true;
  return false;
}
