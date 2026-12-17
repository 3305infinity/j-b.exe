import { SOURCE_META } from "@/lib/sources/catalog";
import { clean } from "@/server/ingestion/text";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Hack Club's hackathon directory.
 *
 * GET https://hackathons.hackclub.com/api/events/upcoming
 * GET https://hackathons.hackclub.com/api/events/all
 *
 * A documented public API with no key, listing student hackathons with
 * their dates, host city and country, and whether they run virtually. It
 * is an independent directory rather than a republisher, so it reaches
 * student-run events that MLH never lists — which is the point of adding
 * it alongside `mlh` rather than instead of it.
 *
 * Hack Club asks for attribution, which is structural here: `externalUrl`
 * and `applicationUrl` are the event's own website, so every click goes to
 * the organiser, and the source is credited on each listing.
 *
 * ## What this source is and is not good for
 *
 * The archive is large and the live window is small — of roughly 900
 * events on record, only a dozen or so are ever in the future at once, and
 * India is often not among them. This connector is therefore worth having
 * for breadth of genuine student events, not as an India coverage fix. It
 * publishes only events that have not yet started, because a hackathon
 * that already ran is not an opportunity, and it says plainly in its
 * warnings how many it dropped for that reason.
 */

interface HackClubEvent {
  id?: string;
  name?: string;
  website?: string;
  start?: string;
  end?: string;
  city?: string;
  state?: string;
  country?: string;
  countryCode?: string;
  virtual?: boolean;
  hybrid?: boolean;
  mlhAssociated?: boolean;
}

const BASE = "https://hackathons.hackclub.com/api/events";

/**
 * `upcoming` is the live window; `all` is the full archive, kept because
 * it is the only way to re-check an event that slipped out of `upcoming`
 * between syncs. Both are filtered to future events before publishing.
 */
const BOARDS = new Set(["upcoming", "all"]);

function describe(event: HackClubEvent, where: string): string {
  const lines: string[] = [];

  const when = event.start ? new Date(event.start) : null;
  const ends = event.end ? new Date(event.end) : null;

  lines.push(
    event.virtual
      ? "Online hackathon."
      : event.hybrid
        ? `Hybrid hackathon, hosted in ${where}.`
        : `In-person hackathon, hosted in ${where}.`,
  );

  if (when && !Number.isNaN(when.getTime())) {
    const to =
      ends && !Number.isNaN(ends.getTime())
        ? ` to ${ends.toISOString().slice(0, 10)}`
        : "";
    lines.push(`Runs ${when.toISOString().slice(0, 10)}${to}.`);
  }

  if (event.mlhAssociated) {
    lines.push("Listed as an MLH-associated event.");
  }

  lines.push(
    "Registration and full details are on the event's own site. " +
      "Listed in the Hack Club hackathons directory (hackathons.hackclub.com).",
  );

  return lines.join("\n");
}

function toJob(event: HackClubEvent): RawJob | null {
  const name = clean(event.name);
  const website = clean(event.website);
  // No name or no link is not a listing anyone can act on, and neither is
  // ever synthesised.
  if (!name || !website || !event.id) return null;
  if (!website.startsWith("http")) return null;

  const start = event.start ? new Date(event.start) : null;
  if (!start || Number.isNaN(start.getTime())) return null;
  // A hackathon that has already begun is not an opportunity.
  if (start.getTime() <= Date.now()) return null;

  const city = clean(event.city);
  const country = clean(event.country);
  const where = [city, country].filter(Boolean).join(", ") || "an undisclosed venue";

  return {
    externalId: event.id,
    externalUrl: website,
    // Hack Club is a directory; the organiser's own site is where people
    // register, so it is both the canonical page and the apply link.
    applicationUrl: website,
    title: name,
    /*
     * Hackathons are run by their organisers, not by Hack Club. Using the
     * event name here keeps the directory from being credited as the host
     * of 900 events it did not run.
     */
    companyName: name,
    location: event.virtual ? "Online" : where,
    city: event.virtual ? undefined : city,
    country: event.virtual ? undefined : country,
    workMode: event.virtual ? "remote" : event.hybrid ? "hybrid" : "onsite",
    employmentType: "Hackathon",
    descriptionText: describe(event, where),
    /*
     * The start date, not a registration close date. Hack Club does not
     * publish when entries close, and guessing one would tell somebody
     * they still had time to sign up when they did not.
     */
    deadline: start.toISOString(),
    raw: event as unknown as Record<string, unknown>,
  };
}

async function fetchEvents(
  board: string,
  http: HttpClient,
  signal?: AbortSignal,
): Promise<HackClubEvent[]> {
  const data = await http.getJson<HackClubEvent[]>(`${BASE}/${board}`, {
    signal,
  });
  return Array.isArray(data) ? data : [];
}

export const hackClubConnector: JobConnector = {
  meta: SOURCE_META.hackclub,

  validateBoard(boardIdentifier) {
    const board = boardIdentifier.trim().toLowerCase();
    if (!BOARDS.has(board)) {
      return {
        ok: false,
        reason: `Hack Club has two feeds: ${[...BOARDS].join(" and ")}.`,
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier, http) {
    try {
      const events = await fetchEvents(
        boardIdentifier.trim().toLowerCase(),
        http,
      );
      if (events.length === 0) {
        return { ok: false, reason: "The feed returned no events." };
      }
      return {
        ok: true,
        jobCount: events.filter((e) => toJob(e) !== null).length,
      };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const { board, http, limit } = ctx;
    const warnings: string[] = [];

    const events = await fetchEvents(
      board.boardIdentifier.trim().toLowerCase(),
      http,
      ctx.signal,
    );

    if (events.length === 0) {
      /*
       * A hard failure rather than an empty success, so the lifecycle pass
       * does not read a broken feed as every hackathon being cancelled.
       */
      throw new Error("The Hack Club events feed returned nothing.");
    }

    const jobs: RawJob[] = [];
    const seen = new Set<string>();
    let past = 0;
    let unusable = 0;

    for (const event of events) {
      const job = toJob(event);
      if (!job) {
        const start = event.start ? new Date(event.start) : null;
        if (start && !Number.isNaN(start.getTime()) && start.getTime() <= Date.now()) {
          past++;
        } else {
          unusable++;
        }
        continue;
      }
      if (seen.has(job.externalId)) continue;
      seen.add(job.externalId);

      jobs.push(job);
      if (jobs.length >= limit) break;
    }

    if (past > 0) {
      warnings.push(`${past} event(s) skipped: already started or finished.`);
    }
    if (unusable > 0) {
      warnings.push(
        `${unusable} event(s) skipped: no usable name, website or start date.`,
      );
    }

    return { jobs, warnings };
  },
};
