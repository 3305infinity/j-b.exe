import { SOURCE_META } from "@/lib/sources/catalog";
import type {
  ConnectorContext,
  ConnectorResult,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Codeforces contests.
 *
 * GET https://codeforces.com/api/contest.list?gym=false
 *
 * An official, documented, unauthenticated API — Codeforces publishes it at
 * /apiHelp specifically so programs can read contest data. `robots.txt`
 * allows all general agents (`User-agent: *` → `Allow: /`) and carries
 * `Content-Signal: search=yes, use=reference`, which is exactly what this
 * is: an index that links back to the contest on Codeforces. The named
 * `Disallow` blocks there are all model-training crawlers; this is not one,
 * and the ingestion client identifies itself honestly rather than borrowing
 * any of their names.
 *
 * ## Why this source exists
 *
 * COMPETITION was at zero. Devpost and Devfolio carry hackathons, which is
 * a different thing — a hackathon is a build-something event over days, a
 * competitive-programming round is a timed problem set. Keeping the
 * category empty while a "Hackathons" shelf was full let the homepage imply
 * coverage the catalog did not have.
 *
 * It is also one of the few genuinely India-open sources available for
 * free: a Codeforces round is open to anyone with an account, anywhere, at
 * no cost. That is a real statement about eligibility rather than an
 * inference from the word "online".
 *
 * ## What is taken, and what is not
 *
 * Only contests in the `BEFORE` phase — announced, not yet started.
 * Registration on Codeforces closes when a round begins, so a running
 * contest is not something a reader can act on, and a finished one is not
 * an opportunity at all. Including running contests put a deadline in the
 * past on the card, which is worse than omitting the listing.
 *
 * The start time is therefore the deadline, and it is a fact the API
 * states rather than one inferred. Contests whose start time is absent —
 * Codeforces omits it for unscheduled events — are skipped, because
 * without it there is nothing to tell the reader about when to enter.
 *
 * There is no "company": the contest host is Codeforces itself, and the
 * `type` field (CF, ICPC, ...) is kept in the description rather than
 * being bent into an employer name.
 *
 * `board` is a scope filter, not a company — one Codeforces board is the
 * whole platform.
 */

interface CodeforcesContest {
  id: number;
  name: string;
  type?: string;
  phase?: string;
  durationSeconds?: number;
  startTimeSeconds?: number;
  /** Set on gym contests only. */
  preparedBy?: string;
  difficulty?: number;
  description?: string;
  kind?: string;
}

interface CodeforcesResponse {
  status: string;
  comment?: string;
  result?: CodeforcesContest[];
}

const URL = "https://codeforces.com/api/contest.list?gym=false";

/**
 * The only phase a reader can still act on.
 *
 * `CODING` means the round is under way and registration has shut; `FINISHED`
 * and the rest are history. Dropping out of this set is what later marks a
 * contest closed, which is the correct lifecycle for an event that has begun.
 */
const OPEN_PHASES = new Set(["BEFORE"]);

/** The only board identifier this connector accepts. */
const BOARD = "contests";

function hours(seconds?: number): string | null {
  if (!seconds || seconds <= 0) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h === 0) return `${m} minutes`;
  return m === 0 ? `${h} hours` : `${h} hours ${m} minutes`;
}

function describe(contest: CodeforcesContest): string {
  const lines: string[] = [];

  if (contest.type) lines.push(`Contest format: ${contest.type}.`);

  const duration = hours(contest.durationSeconds);
  if (duration) lines.push(`Duration: ${duration}.`);

  if (contest.startTimeSeconds) {
    lines.push(
      `Starts ${new Date(contest.startTimeSeconds * 1000).toISOString()}. ` +
        "Registration on Codeforces closes when the contest begins.",
    );
  }

  // Stated plainly because it is the thing that makes this listing useful
  // to an Indian student, and it is a fact about the platform rather than
  // an inference from the contest being online.
  lines.push(
    "Codeforces contests are free to enter and open to participants " +
      "worldwide, including India. A Codeforces account is required.",
  );

  if (contest.description) lines.push(contest.description);

  return lines.join("\n");
}

export const codeforcesConnector: JobConnector = {
  meta: SOURCE_META.codeforces,

  validateBoard(boardIdentifier) {
    if (boardIdentifier.trim().toLowerCase() !== BOARD) {
      return {
        ok: false,
        reason: `Codeforces has one board: "${BOARD}". It is the whole platform, not a company.`,
      };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http) {
    const data = await http.getJson<CodeforcesResponse>(URL);
    const open = (data.result ?? []).filter((c) =>
      OPEN_PHASES.has(c.phase ?? ""),
    );
    return { ok: data.status === "OK" && open.length > 0, jobCount: open.length };
  },

  async fetchJobs({
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];

    const data = await http.getJson<CodeforcesResponse>(URL);

    if (data.status !== "OK") {
      // Surfaced rather than swallowed: a non-OK status means the run
      // produced nothing, and a silent empty result looks like "no
      // contests today".
      return {
        jobs: [],
        warnings: [
          `Codeforces API returned status ${data.status}${
            data.comment ? `: ${data.comment}` : ""
          }`,
        ],
      };
    }

    // Soonest first, so a capped run keeps the contests closest to now.
    const open = (data.result ?? [])
      .filter((c) => OPEN_PHASES.has(c.phase ?? ""))
      .sort((a, b) => (a.startTimeSeconds ?? 0) - (b.startTimeSeconds ?? 0));

    for (const contest of open) {
      if (jobs.length >= limit) break;

      if (!contest.id || !contest.name) {
        warnings.push("Skipped a Codeforces contest missing id or name");
        continue;
      }

      if (!contest.startTimeSeconds) {
        // No scheduled start means nothing to tell the reader about when
        // entry closes. Skipped rather than listed without one.
        warnings.push(
          `Skipped Codeforces contest ${contest.id} with no scheduled start time`,
        );
        continue;
      }

      const url = `https://codeforces.com/contest/${contest.id}`;
      const start = new Date(contest.startTimeSeconds * 1000).toISOString();

      jobs.push({
        externalId: String(contest.id),
        externalUrl: url,
        // The contest page is where you register, so this is a real link
        // rather than one assembled hopefully.
        applicationUrl: `https://codeforces.com/contestRegistration/${contest.id}`,
        title: contest.name.trim(),
        // The host, named honestly. These are run by Codeforces, not by an
        // employer, and inventing one would misattribute the event.
        companyName: "Codeforces",
        location: "Online",
        workMode: "remote",
        // Lands on COMPETITION in classification — deliberately not
        // "Hackathon", which is a different kind of event.
        employmentType: "Competition",
        descriptionText: describe(contest),
        // Registration closes when the round begins — stated by the API,
        // not inferred.
        deadline: start,
        raw: contest,
      });
    }

    logger.debug("codeforces fetched", {
      open: open.length,
      taken: jobs.length,
    });

    return { jobs, warnings };
  },
};
