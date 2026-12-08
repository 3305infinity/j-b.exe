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
 * Devpost hackathons.
 *
 * GET https://devpost.com/api/hackathons?status[]=open&page=N
 *
 * The same unauthenticated JSON endpoint Devpost's own listing page calls.
 * `robots.txt` disallows nothing for general agents (it blocks a handful of
 * named SEO/AI crawlers, none of which we are), so this is the same posture
 * as the public ATS feeds already integrated here.
 *
 * This is the first non-job source in the catalog. It exists because
 * hackathons, buildathons and competitions were all at exactly zero — the
 * six ATS connectors are job boards and structurally cannot carry them.
 *
 * ## What is and is not taken from the payload
 *
 * Devpost gives a submission *period* as display text ("Oct 27 - Dec 22,
 * 2026"), not as a date pair. The closing date is parsed from the end of
 * that range only when it is unambiguous, and left unset otherwise — a
 * guessed deadline on a hackathon is worse than none, because entrants plan
 * around it.
 *
 * Prize amounts arrive as HTML (`$<span …>120,000</span>`) and are reduced
 * to the text Devpost displays. They are carried as the raw wording rather
 * than a parsed figure: prize pools are not salaries and must not be
 * normalised into one.
 *
 * `board` here is a status filter — `open`, `upcoming` or `all` — not a
 * company. One Devpost board is the whole platform.
 */

interface DevpostLocation {
  icon?: string;
  location?: string;
}

interface DevpostTheme {
  id?: number;
  name?: string;
}

interface DevpostHackathon {
  id: number;
  title: string;
  url: string;
  organization_name?: string;
  displayed_location?: DevpostLocation;
  open_state?: string;
  prize_amount?: string;
  registrations_count?: number;
  submission_period_dates?: string;
  themes?: DevpostTheme[];
  invite_only?: boolean;
  eligibility_requirement_invite_only_description?: string;
  time_left_to_submission?: string;
  thumbnail_url?: string;
  featured?: boolean;
}

interface DevpostPage {
  hackathons?: DevpostHackathon[];
  meta?: { total_count?: number };
}

const BASE = "https://devpost.com/api/hackathons";

/** Devpost's own paging size. */
const PER_PAGE = 9;

/** Status filters a board identifier may request. */
const STATUSES = new Set(["open", "upcoming", "ended", "all"]);

/** Strips the HTML Devpost wraps prize figures in. */
function plainPrize(value?: string): string | undefined {
  if (!value) return undefined;
  const text = value.replace(/<[^>]*>/g, "").trim();
  return text && text !== "$" ? text : undefined;
}

/**
 * The closing date from a display range like "Oct 27 - Dec 22, 2026".
 *
 * Returns undefined unless the tail parses cleanly to a real date. Devpost
 * writes these for humans and the formats vary; anything uncertain is left
 * unset rather than turned into a deadline somebody might plan around.
 */
export function parseSubmissionEnd(range?: string): string | undefined {
  if (!range) return undefined;

  // "Oct 27 - Dec 22, 2026" -> "Dec 22, 2026"
  const tail = range.split(/\s[-–]\s/).pop()?.trim();
  if (!tail) return undefined;

  // Require a year in the tail: "Dec 22" alone is ambiguous.
  if (!/\b\d{4}\b/.test(tail)) return undefined;

  const parsed = Date.parse(tail);
  if (Number.isNaN(parsed)) return undefined;

  // Devpost submission periods close at end of day in an unstated timezone.
  // The date is kept; the time is not invented beyond midnight UTC.
  return new Date(parsed).toISOString();
}

/** A readable description from the structured fields Devpost provides. */
function describe(h: DevpostHackathon): string {
  const lines: string[] = [];

  if (h.organization_name) lines.push(`Organised by ${h.organization_name}.`);

  const location = h.displayed_location?.location;
  if (location) lines.push(`Location: ${location}.`);

  if (h.submission_period_dates) {
    lines.push(`Submission period: ${h.submission_period_dates}.`);
  }

  const prize = plainPrize(h.prize_amount);
  if (prize) lines.push(`Prize pool: ${prize}.`);

  const themes = (h.themes ?? [])
    .map((t) => t.name)
    .filter((n): n is string => Boolean(n));
  if (themes.length > 0) lines.push(`Themes: ${themes.join(", ")}.`);

  if (typeof h.registrations_count === "number") {
    lines.push(`${h.registrations_count} participants registered so far.`);
  }

  if (h.invite_only) {
    lines.push(
      `Invite only. ${h.eligibility_requirement_invite_only_description ?? ""}`.trim(),
    );
  }

  if (h.time_left_to_submission) {
    lines.push(`Time left to submit: ${h.time_left_to_submission}.`);
  }

  return lines.join("\n");
}

async function fetchPage(
  http: HttpClient,
  status: string,
  page: number,
): Promise<DevpostPage> {
  const query =
    status === "all"
      ? `page=${page}`
      : `status[]=${encodeURIComponent(status)}&page=${page}`;

  return http.getJson<DevpostPage>(`${BASE}?${query}`);
}

export const devpostConnector: JobConnector = {
  meta: SOURCE_META.devpost,

  validateBoard(boardIdentifier) {
    const value = boardIdentifier.trim().toLowerCase();
    if (!STATUSES.has(value)) {
      return {
        ok: false,
        reason: `Devpost boards are status filters: ${[...STATUSES].join(", ")}`,
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier, http) {
    const page = await fetchPage(http, boardIdentifier.trim().toLowerCase(), 1);
    const jobCount = page.meta?.total_count ?? page.hackathons?.length ?? 0;
    return { ok: (page.hackathons?.length ?? 0) > 0, jobCount };
  },

  async fetchJobs({
    board,
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];
    const status = board.boardIdentifier.trim().toLowerCase();

    const seen = new Set<number>();

    for (let page = 1; jobs.length < limit; page++) {
      const data = await fetchPage(http, status, page);
      const batch = data.hackathons ?? [];

      if (batch.length === 0) break;

      for (const h of batch) {
        if (jobs.length >= limit) break;
        if (!h.id || !h.title || !h.url) {
          warnings.push("Skipped a Devpost hackathon missing id/title/url");
          continue;
        }
        // The API can repeat a featured entry across pages.
        if (seen.has(h.id)) continue;
        seen.add(h.id);

        const location = clean(h.displayed_location?.location);
        const online = /online|everywhere|worldwide/i.test(location ?? "");

        const description = describe(h);

        jobs.push({
          externalId: String(h.id),
          // Devpost's hackathon page *is* where you register, so both URLs
          // are the same real link rather than a synthesised one.
          externalUrl: h.url,
          applicationUrl: h.url,
          title: h.title.trim(),
          // The host organisation, not Devpost. Attribution stays with
          // whoever actually runs the event.
          companyName: clean(h.organization_name) ?? "Devpost",
          location,
          workMode: online ? "remote" : undefined,
          // Drives classification: "hackathon" lands on HACKATHON, while a
          // title naming a challenge or datathon lands on COMPETITION.
          employmentType: "Hackathon",
          descriptionText: description || undefined,
          deadline: parseSubmissionEnd(h.submission_period_dates),
          skills: (h.themes ?? [])
            .map((t) => t.name)
            .filter((n): n is string => Boolean(n)),
          raw: h,
        });
      }

      const total = data.meta?.total_count;
      if (typeof total === "number" && page * PER_PAGE >= total) break;
      // Defensive: Devpost has thousands of pages of ended events.
      if (page >= 60) {
        warnings.push("Stopped paging Devpost at 60 pages");
        break;
      }
    }

    logger.debug("devpost fetched", { status, count: jobs.length });

    return { jobs, warnings };
  },
};
