import { SOURCE_META } from "@/lib/sources/catalog";
import type {
  ConnectorContext,
  ConnectorResult,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Topcoder challenges.
 *
 * GET https://api.topcoder.com/v6/challenges
 *
 * Public and unauthenticated for reads. The v5 path that most
 * documentation still points at now answers 404; v6 is the live one, and
 * it was confirmed against the real service rather than taken from a
 * guide. Writes need an Auth0 token; nothing here writes.
 *
 * ## What this adds, honestly
 *
 * Not much, and that is worth stating. Of the 100 most recently updated
 * challenges, exactly one had registration still open when this connector
 * was written. Topcoder is a smaller platform than it was, and this will
 * contribute a handful of listings, not hundreds. It earns its place
 * because COMPETITION is a nearly empty category and because a paid
 * design/development/data-science challenge open to anyone worldwide is a
 * genuinely different opportunity from a Codeforces round or a hackathon.
 *
 * ## Why the filtering is done here and not in the query
 *
 * The API's own filters do not mean what they appear to. `status=Active`
 * returns nothing; `currentPhaseName=Registration` happily returns
 * challenges cancelled in 2023 whose registration closed years ago. So
 * the request asks only for the most recently updated page and every
 * decision about whether a reader can still act is made below, from dates
 * the payload states outright:
 *
 *   - the status is not a cancelled, completed or deleted one, and
 *   - `registrationEndDate` is in the future.
 *
 * Both are facts in the record. Nothing is inferred from a challenge
 * merely existing.
 */

interface TopcoderPrize {
  type?: string;
  value?: number;
}

interface TopcoderChallenge {
  id?: string;
  name?: string;
  description?: string;
  status?: string;
  track?: { name?: string };
  type?: { name?: string };
  tags?: string[];
  skills?: { name?: string }[];
  startDate?: string;
  endDate?: string;
  registrationEndDate?: string;
  submissionEndDate?: string;
  numOfRegistrants?: number;
  prizeSets?: { type?: string; prizes?: TopcoderPrize[] }[];
}

const API = "https://api.topcoder.com/v6/challenges";

/** One page of the most recently updated challenges. */
const PAGE = 100;

/**
 * Statuses that mean the challenge is over or was called off.
 *
 * Matched as substrings because Topcoder carries several cancellation
 * variants — `CANCELLED_CLIENT_REQUEST`, `CANCELLED_FAILED_REVIEW` and
 * others — and a new one appearing should drop out of the catalogue
 * rather than quietly become a listing.
 */
const DEAD_STATUS = /CANCEL|COMPLET|DELET/i;

/** The only board identifier this connector accepts. */
const BOARD = "challenges";

function prizeLine(challenge: TopcoderChallenge): string | null {
  const placement = (challenge.prizeSets ?? []).find(
    (s) => s.type === "PLACEMENT",
  );
  const prizes = (placement?.prizes ?? [])
    .map((p) => (typeof p.value === "number" ? p.value : null))
    .filter((v): v is number => v !== null);

  if (prizes.length === 0) return null;

  // Reported exactly as the payload gives it. The currency is read from
  // the prize type rather than assumed to be dollars.
  const currency = placement?.prizes?.[0]?.type ?? "";
  const total = prizes.reduce((a, b) => a + b, 0);
  return `Prize pool: ${total.toLocaleString("en-US")} ${currency} across ${
    prizes.length
  } place${prizes.length === 1 ? "" : "s"}.`;
}

function describe(challenge: TopcoderChallenge): string {
  const lines: string[] = [];

  const track = challenge.track?.name;
  const type = challenge.type?.name;
  if (track || type) {
    lines.push(
      `${[type, track].filter(Boolean).join(" · ")} challenge on Topcoder.`,
    );
  }

  const prize = prizeLine(challenge);
  if (prize) lines.push(prize);

  if (challenge.registrationEndDate) {
    lines.push(`Registration closes ${challenge.registrationEndDate}.`);
  }
  if (challenge.submissionEndDate) {
    lines.push(`Submissions close ${challenge.submissionEndDate}.`);
  }

  // A fact about the platform, not an inference from the word "online".
  lines.push(
    "Topcoder challenges are open to registered members worldwide, " +
      "including India, at no cost to enter.",
  );

  // The source's own description, kept verbatim and last so the facts
  // above are readable even when it runs long.
  if (challenge.description) lines.push("", challenge.description);

  return lines.join("\n");
}

/** Open means: not dead, and registration has not closed yet. */
function isOpen(challenge: TopcoderChallenge, now: number): boolean {
  if (DEAD_STATUS.test(challenge.status ?? "")) return false;
  if (!challenge.registrationEndDate) return false;
  const closes = new Date(challenge.registrationEndDate).getTime();
  return Number.isFinite(closes) && closes > now;
}

async function fetchPage(
  http: ConnectorContext["http"],
): Promise<TopcoderChallenge[]> {
  const url = `${API}?sortBy=updated&sortOrder=desc&perPage=${PAGE}`;
  const data = await http.getJson<TopcoderChallenge[] | { message?: string }>(
    url,
  );
  // The error shape is an object, not an array; treated as no results
  // rather than crashing on `.filter`.
  return Array.isArray(data) ? data : [];
}

export const topcoderConnector: JobConnector = {
  meta: SOURCE_META.topcoder,

  validateBoard(boardIdentifier) {
    if (boardIdentifier.trim().toLowerCase() !== BOARD) {
      return {
        ok: false,
        reason: `Topcoder has one board: "${BOARD}". It is the whole platform, not a company.`,
      };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http) {
    const all = await fetchPage(http);
    const open = all.filter((c) => isOpen(c, Date.now()));
    // `ok` on a reachable API even with nothing open: an empty week is not
    // a broken board, and marking it unhealthy would disable it.
    return { ok: Array.isArray(all), jobCount: open.length };
  },

  async fetchJobs({
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];
    const now = Date.now();

    const all = await fetchPage(http);

    // Soonest deadline first, so a capped run keeps the ones closing next.
    const open = all
      .filter((c) => isOpen(c, now))
      .sort(
        (a, b) =>
          new Date(a.registrationEndDate ?? 0).getTime() -
          new Date(b.registrationEndDate ?? 0).getTime(),
      );

    for (const challenge of open) {
      if (jobs.length >= limit) break;

      if (!challenge.id || !challenge.name) {
        warnings.push("Skipped a Topcoder challenge missing id or name");
        continue;
      }

      const url = `https://www.topcoder.com/challenges/${challenge.id}`;

      jobs.push({
        externalId: challenge.id,
        externalUrl: url,
        // Registration happens on the challenge page itself; there is no
        // separate apply endpoint to point at.
        applicationUrl: url,
        title: challenge.name.trim(),
        // The host, named honestly. These are run by Topcoder on behalf of
        // clients it does not disclose, so inventing an employer here
        // would misattribute the work.
        companyName: "Topcoder",
        location: "Online",
        workMode: "remote",
        employmentType: "Competition",
        descriptionText: describe(challenge),
        // Stated by the payload. This is when entry closes, which is the
        // date a reader has to act on — not `endDate`, which is when the
        // challenge finishes.
        deadline: challenge.registrationEndDate,
        // Topcoder's own tags plus any declared skills, deduplicated.
        skills: [
          ...new Set(
            [
              ...(challenge.tags ?? []),
              ...(challenge.skills ?? []).map((s) => s.name ?? ""),
            ]
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ],
        raw: challenge,
      });
    }

    logger.debug("topcoder fetched", {
      scanned: all.length,
      open: open.length,
      taken: jobs.length,
    });

    if (all.length > 0 && open.length === 0) {
      // Said out loud. A reachable API with nothing open looks identical
      // to a broken parser unless the run says which one it was.
      warnings.push(
        `Topcoder returned ${all.length} challenges, none with registration still open.`,
      );
    }

    return { jobs, warnings };
  },
};
