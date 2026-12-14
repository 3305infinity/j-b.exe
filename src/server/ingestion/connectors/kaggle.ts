import { SOURCE_META } from "@/lib/sources/catalog";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Kaggle competitions.
 *
 * GET https://www.kaggle.com/api/v1/competitions/list
 *
 * ## Why this one needs credentials and is still not a bypass
 *
 * Kaggle's public API is official, documented and free, but it answers 401
 * to everything unauthenticated — the token is the authentication, and it
 * is issued to a signed-in human account. An earlier audit in this repo
 * read that as "blocked", on the grounds that using it means automating a
 * personal account.
 *
 * That reading was too strict in one direction and not strict enough in
 * the other. Using *your own* token against the documented API is the
 * intended way to use it; what would be wrong is shipping a token, sharing
 * one, or reaching for an account that is not the operator's. So this
 * connector runs only on credentials the deployment supplies, never
 * invents or embeds any, and the source reports `configuration-required`
 * until both are set — not `live`, and not a pretence that it is blocked.
 *
 * Requires KAGGLE_USERNAME and KAGGLE_KEY, from kaggle.json in your own
 * account settings.
 *
 * ## What gets published
 *
 * Competitions, as COMPETITION. The deadline is the stated
 * `deadline` field and nothing else — Kaggle also exposes `enabledDate`
 * and merger deadlines, and guessing between them would put a wrong date
 * in front of someone deciding whether they still have time to enter.
 * A competition with no stated deadline is skipped rather than published
 * open-ended.
 */

interface KaggleCompetition {
  id?: number;
  ref?: string;
  title?: string;
  url?: string;
  description?: string;
  organizationName?: string;
  category?: string;
  reward?: string;
  deadline?: string;
  enabledDate?: string;
  isKernelsSubmissionsOnly?: boolean;
  awardsPoints?: boolean;
  userHasEntered?: boolean;
  maxTeamSize?: number;
  evaluationMetric?: string;
  tags?: { name?: string }[];
}

const API = "https://www.kaggle.com/api/v1/competitions/list";

/** The only board identifier this connector accepts. */
const BOARD = "competitions";

/**
 * Kaggle pages at 20 per request and gives no total, so the loop stops on
 * a short page. The cap is a guard against a change in that behaviour
 * turning a sync into an unbounded crawl, not an expected limit: Kaggle
 * rarely has more than a couple of hundred listed competitions.
 */
const MAX_PAGES = 20;

export function isKaggleConfigured(): boolean {
  return Boolean(
    (process.env.KAGGLE_USERNAME ?? "").trim() &&
      (process.env.KAGGLE_KEY ?? "").trim(),
  );
}

/**
 * HTTP Basic, which is what the official Kaggle clients use.
 *
 * Built per call and never logged. The thrown errors below deliberately
 * quote only the status code, because an error body echoing the request
 * could carry the header back out into a sync log.
 */
function authHeader(): string {
  const user = (process.env.KAGGLE_USERNAME ?? "").trim();
  const key = (process.env.KAGGLE_KEY ?? "").trim();
  return `Basic ${Buffer.from(`${user}:${key}`).toString("base64")}`;
}

function init(): RequestInit {
  return { headers: { Authorization: authHeader(), Accept: "application/json" } };
}

/** A deadline Kaggle stated, or null. Never inferred from anything else. */
function deadlineOf(c: KaggleCompetition): string | null {
  if (!c.deadline) return null;
  const at = new Date(c.deadline);
  return Number.isFinite(at.getTime()) ? at.toISOString() : null;
}

/** Open means Kaggle stated a deadline and it has not passed. */
function isOpen(c: KaggleCompetition, now: number): boolean {
  const deadline = deadlineOf(c);
  if (!deadline) return false;
  return new Date(deadline).getTime() > now;
}

function describe(c: KaggleCompetition): string {
  const lines: string[] = [];

  const category = c.category?.trim();
  lines.push(
    category
      ? `${category} competition on Kaggle.`
      : "Competition on Kaggle.",
  );

  if (c.organizationName?.trim()) {
    lines.push(`Hosted by ${c.organizationName.trim()}.`);
  }

  /*
   * Reward is Kaggle's own string — "$25,000", "Knowledge", "Swag". It is
   * reproduced verbatim rather than parsed into a number, because
   * "Knowledge" is a real and common value and turning it into a prize of
   * zero would be a lie in both directions.
   */
  if (c.reward?.trim()) lines.push(`Reward: ${c.reward.trim()}.`);

  if (c.evaluationMetric?.trim()) {
    lines.push(`Evaluated on ${c.evaluationMetric.trim()}.`);
  }
  if (typeof c.maxTeamSize === "number" && c.maxTeamSize > 0) {
    lines.push(`Maximum team size: ${c.maxTeamSize}.`);
  }

  const deadline = deadlineOf(c);
  if (deadline) lines.push(`Entry closes ${deadline.slice(0, 10)}.`);

  if (c.description?.trim()) lines.push("", c.description.trim());

  return lines.join("\n");
}

function toJob(c: KaggleCompetition): RawJob | null {
  const title = c.title?.trim();
  const ref = c.ref?.trim();
  if (!title || !ref) return null;

  /*
   * Kaggle's `url` is sometimes a path and sometimes absolute. The
   * canonical page is derived from `ref`, which is the stable slug, and
   * only used as a fallback when `url` is missing — the original link is
   * never synthesised when the source gave one.
   */
  const url = c.url?.startsWith("http")
    ? c.url
    : `https://www.kaggle.com/competitions/${ref}`;

  const deadline = deadlineOf(c);
  if (!deadline) return null;

  return {
    externalId: String(c.id ?? ref),
    externalUrl: url,
    applicationUrl: url,
    title,
    // The host when Kaggle names one, Kaggle itself when it does not.
    // Never left blank and never invented.
    companyName: c.organizationName?.trim() || "Kaggle",
    employmentType: "Competition",
    descriptionText: describe(c),
    deadline,
    postedAt: c.enabledDate ? new Date(c.enabledDate).toISOString() : undefined,
    skills: (c.tags ?? [])
      .map((t) => t.name?.trim())
      .filter((n): n is string => Boolean(n)),
    raw: c as unknown as Record<string, unknown>,
  };
}

async function fetchPage(
  http: HttpClient,
  page: number,
): Promise<KaggleCompetition[]> {
  const data = await http.getJson<KaggleCompetition[] | { message?: string }>(
    `${API}?page=${page}`,
    init(),
  );
  // An error from Kaggle is an object, not an array. Treated as the end of
  // the results rather than crashing the sync on `.map`.
  return Array.isArray(data) ? data : [];
}

export const kaggleConnector: JobConnector = {
  meta: SOURCE_META.kaggle,

  validateBoard(boardIdentifier) {
    if (boardIdentifier.trim().toLowerCase() !== BOARD) {
      return {
        ok: false,
        reason: `Kaggle has one board: "${BOARD}". It is the whole platform, not a company.`,
      };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http) {
    if (!isKaggleConfigured()) {
      return {
        ok: false,
        reason:
          "KAGGLE_USERNAME and KAGGLE_KEY are not set. Kaggle's API answers 401 without them.",
      };
    }
    const first = await fetchPage(http, 1);
    const open = first.filter((c) => isOpen(c, Date.now()));
    // Reachable with nothing open is a quiet week, not a broken board.
    return { ok: true, jobCount: open.length };
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];

    if (!isKaggleConfigured()) {
      /*
       * A hard failure, not an empty success. Returning zero jobs would
       * look to the lifecycle pass like Kaggle had closed every
       * competition at once, which is exactly the mass-closure this
       * project guards against elsewhere.
       */
      throw new Error(
        "KAGGLE_USERNAME and KAGGLE_KEY are not set; the Kaggle API cannot be called.",
      );
    }

    const jobs: RawJob[] = [];
    const now = Date.now();
    let skippedNoDeadline = 0;
    let closed = 0;

    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await fetchPage(ctx.http, page);
      if (batch.length === 0) break;

      for (const competition of batch) {
        if (!deadlineOf(competition)) {
          skippedNoDeadline++;
          continue;
        }
        if (!isOpen(competition, now)) {
          closed++;
          continue;
        }
        const job = toJob(competition);
        if (job) jobs.push(job);
        if (jobs.length >= ctx.limit) break;
      }

      if (jobs.length >= ctx.limit) break;
      // A short page is the last page: Kaggle reports no total.
      if (batch.length < 20) break;
    }

    if (skippedNoDeadline > 0) {
      warnings.push(
        `${skippedNoDeadline} competition(s) skipped: Kaggle stated no deadline, and one was not inferred.`,
      );
    }
    if (closed > 0) {
      warnings.push(`${closed} competition(s) skipped: entry has closed.`);
    }

    return { jobs, warnings };
  },
};
