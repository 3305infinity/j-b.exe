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
 * Major League Hacking — the student hackathon season.
 *
 * GET https://www.mlh.com/seasons/{year}/events
 *
 * ## Why HTML, and why that is fine here
 *
 * MLH has no public API, but its season pages carry complete schema.org
 * `Event` microdata: `url`, `startDate`, `endDate`, `image`, and a nested
 * `Place`/`PostalAddress` with locality, region and ISO country. That is
 * structured data a site publishes *so that machines read it* — the same
 * contract as a JSON feed, in a different envelope. Parsing it is not
 * screen-scraping; attributes carry the meaning, and a visual redesign
 * does not move them.
 *
 * `robots.txt` allows `/` and disallows only account, admin, invite and
 * promo-code paths. The season pages are not among them, and the file
 * additionally declares `Content-Signal: search=yes, ai-input=yes`.
 *
 * ## What this adds
 *
 * MLH runs the student hackathon circuit — the events a university
 * student can actually attend, several of them in India each season.
 * Devpost and Devfolio between them carry the online and Indian-platform
 * events; this is the third leg, and the only one where the organiser is
 * a university rather than a company.
 *
 * ## What is not taken
 *
 * MLH publishes no prize pool and no registration deadline. Both are left
 * unset rather than inferred from the start date — a hackathon's
 * registration usually closes well before it begins, and guessing that
 * would mislead exactly the person planning around it.
 *
 * `board` is a season year, e.g. "2026". One season is one board.
 */

const BASE = "https://www.mlh.com/seasons";

/** Seasons MLH actually publishes. A four-digit year, nothing else. */
function validSeason(value: string): boolean {
  if (!/^\d{4}$/.test(value)) return false;
  const year = Number(value);
  // MLH's first season was 2013; a few years ahead covers announcements.
  return year >= 2013 && year <= new Date().getFullYear() + 3;
}

export interface MlhEvent {
  name: string;
  url: string;
  startDate?: string;
  endDate?: string;
  image?: string;
  locality?: string;
  region?: string;
  country?: string;
  attendanceMode?: string;
  free?: boolean;
}

function attr(block: string, prop: string): string | undefined {
  // `<meta itemProp="startDate" content="..."/>` — content attribute form.
  const meta = new RegExp(
    `itemProp=["']${prop}["'][^>]*content=["']([^"']*)["']`,
    "i",
  ).exec(block);
  if (meta?.[1]) return meta[1];

  // `<span itemProp="name">Hyderabad, Telangana</span>` — text form. MLH
  // injects an HTML comment between the parts, which is stripped.
  const text = new RegExp(
    `itemProp=["']${prop}["'][^>]*>([\\s\\S]*?)<\\/`,
    "i",
  ).exec(block);
  if (!text?.[1]) return undefined;

  return text[1]
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split the page into one block per `schema.org/Event`.
 *
 * Each event's microdata sits between its own `itemType="…/Event"` and the
 * next one, so splitting on that marker gives self-contained blocks
 * without needing to balance tags.
 */
export function parseEvents(html: string): MlhEvent[] {
  const marker = /itemType=["']https:\/\/schema\.org\/Event["']/gi;
  const starts: number[] = [];
  for (const match of html.matchAll(marker)) {
    if (match.index !== undefined) starts.push(match.index);
  }

  const events: MlhEvent[] = [];

  for (let i = 0; i < starts.length; i++) {
    const block = html.slice(starts[i], starts[i + 1] ?? html.length);

    const url = attr(block, "url");
    if (!url) continue;

    /*
     * The event name is the card heading, not a microdata property —
     * `itemProp="name"` inside the block belongs to the nested `Place`.
     * The first `<h4>` after the marker is the event; the `Place` name is
     * read separately below and used only for location.
     */
    const heading = /<h4[^>]*>([\s\S]*?)<\/h4>/i.exec(block);
    const name = heading?.[1]
      ?.replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (!name) continue;

    events.push({
      name,
      url,
      startDate: attr(block, "startDate"),
      endDate: attr(block, "endDate"),
      image: attr(block, "image"),
      locality: attr(block, "addressLocality"),
      region: attr(block, "addressRegion"),
      country: attr(block, "addressCountry"),
      attendanceMode: attr(block, "eventAttendanceMode"),
      free: attr(block, "isAccessibleForFree") === "true",
    });
  }

  return events;
}

/** "Hyderabad, Telangana, IN" from whatever parts exist. Never invented. */
function placeOf(event: MlhEvent): string | undefined {
  const parts = [event.locality, event.region, event.country].filter(
    (p): p is string => Boolean(p && p.trim()),
  );
  return parts.length > 0 ? parts.join(", ") : undefined;
}

function describe(event: MlhEvent): string {
  const lines: string[] = [];

  const place = placeOf(event);
  if (place) lines.push(`Location: ${place}.`);

  if (event.startDate) {
    const start = new Date(event.startDate);
    const end = event.endDate ? new Date(event.endDate) : null;
    if (!Number.isNaN(start.getTime())) {
      lines.push(
        end && !Number.isNaN(end.getTime())
          ? `Runs ${start.toDateString()} to ${end.toDateString()}.`
          : `Starts ${start.toDateString()}.`,
      );
    }
  }

  if (event.attendanceMode?.includes("Online")) {
    lines.push("Attended online.");
  } else if (event.attendanceMode?.includes("Offline")) {
    lines.push("Attended in person.");
  }

  if (event.free) lines.push("Free to enter.");

  lines.push("Part of the Major League Hacking season.");

  return lines.join("\n");
}

async function fetchSeason(http: HttpClient, season: string): Promise<string> {
  return http.getText(`${BASE}/${season}/events`, {
    headers: { Accept: "text/html,application/xhtml+xml" },
  });
}

export const mlhConnector: JobConnector = {
  meta: SOURCE_META.mlh,

  validateBoard(boardIdentifier) {
    const value = boardIdentifier.trim();
    if (!validSeason(value)) {
      return {
        ok: false,
        reason: "MLH boards are season years, e.g. 2026",
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier, http) {
    const html = await fetchSeason(http, boardIdentifier.trim());
    const events = parseEvents(html);
    return { ok: events.length > 0, jobCount: events.length };
  },

  async fetchJobs({
    board,
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];
    const season = board.boardIdentifier.trim();

    const html = await fetchSeason(http, season);
    const events = parseEvents(html);

    if (events.length === 0) {
      /*
       * Zero is reported as a warning rather than silently returned.
       * MLH publishing an empty season and MLH changing its markup look
       * identical from here, and the second one needs a person.
       */
      warnings.push(
        `No schema.org/Event microdata found on the ${season} season page. ` +
          "Either the season is empty or the page markup changed.",
      );
    }

    const seen = new Set<string>();

    for (const event of events) {
      if (jobs.length >= limit) break;

      /*
       * The event's own site is the identifier. MLH exposes no numeric id,
       * and the URL is what stays stable across seasons — a renamed event
       * at the same domain is the same event.
       */
      const externalId = `${season}:${event.url}`;
      if (seen.has(externalId)) continue;
      seen.add(externalId);

      const online = event.attendanceMode?.includes("Online") ?? false;

      jobs.push({
        externalId,
        externalUrl: event.url,
        // MLH links straight to the organiser's own site, which is where
        // registration happens. No intermediate page is invented.
        applicationUrl: event.url,
        title: event.name,
        /*
         * The organiser is not named in the microdata — only the venue is.
         * Attribution goes to MLH as the season it belongs to, rather than
         * to a company name we would have to guess from the event title.
         */
        companyName: "Major League Hacking",
        location: clean(placeOf(event)),
        workMode: online ? "remote" : undefined,
        employmentType: "Hackathon",
        descriptionText: describe(event),
        /*
         * `postedAt` is not the start date and MLH does not publish one,
         * so it stays unset. The deadline likewise: see the module note.
         */
        raw: event,
      });
    }

    logger.debug("mlh fetched", { season, count: jobs.length });

    return { jobs, warnings };
  },
};
