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
 * Devfolio hackathons.
 *
 * POST https://api.devfolio.co/api/search/hackathons
 *
 * The unauthenticated search endpoint Devfolio's own listing page calls.
 * `robots.txt` disallows nothing, same posture as the public ATS feeds here.
 *
 * Devfolio is the India-first counterpart to Devpost, and the reason both
 * are integrated rather than one: Devpost's catalogue is overwhelmingly US
 * and European, while Devfolio carries the Indian student hackathon circuit
 * this product is aimed at.
 *
 * It is also the richest hackathon payload available — it states the
 * registration deadline separately from the event dates, and gives team
 * size bounds. Those are different facts and are kept apart:
 *
 *   reg_ends_at  the date you can no longer enter   -> `deadline`
 *   starts_at    the date the event itself begins   -> described, not a deadline
 *
 * Collapsing them would tell someone an event is still open on the morning
 * it starts, when registration closed a week earlier.
 */

interface DevfolioTheme {
  name?: string;
}

interface DevfolioPrize {
  name?: string;
  description?: string;
}

interface DevfolioSetting {
  reg_starts_at?: string | null;
  reg_ends_at?: string | null;
  winner_announce_at?: string | null;
  external_apply_url?: string | null;
  subdomain?: string | null;
  site?: string | null;
  women_only?: boolean | null;
}

interface DevfolioHackathon {
  uuid: string;
  name: string;
  slug?: string;
  tagline?: string | null;
  desc?: string | null;
  type?: string;
  status?: string;
  starts_at?: string | null;
  ends_at?: string | null;
  city?: string | null;
  country?: string | null;
  location?: string | null;
  is_online?: boolean | null;
  team_min?: number | null;
  team_size?: number | null;
  participants_count?: number | null;
  themes?: DevfolioTheme[];
  prizes?: DevfolioPrize[];
  hackathon_setting?: DevfolioSetting | null;
  hosted_by?: string | null;
  apply_mode?: string | null;
}

interface DevfolioResponse {
  hits?: {
    total?: { value?: number };
    hits?: { _source?: DevfolioHackathon }[];
  };
}

const ENDPOINT = "https://api.devfolio.co/api/search/hackathons";

/** Devfolio's own filters. A board identifier selects one. */
const MODES = new Set(["application_open", "upcoming", "ended", "all"]);

const PAGE_SIZE = 25;

/** The event's public page, which is where registration happens. */
function hackathonUrl(h: DevfolioHackathon): string | undefined {
  const subdomain = clean(h.hackathon_setting?.subdomain);
  if (subdomain) return `https://${subdomain}.devfolio.co`;

  const slug = clean(h.slug);
  return slug ? `https://devfolio.co/projects/${slug}` : undefined;
}

/** A readable description built only from fields Devfolio actually sets. */
function describe(h: DevfolioHackathon): string {
  const lines: string[] = [];

  if (h.tagline) lines.push(h.tagline.trim());

  const setting = h.hackathon_setting ?? {};

  if (h.starts_at) {
    const start = new Date(h.starts_at).toUTCString();
    const end = h.ends_at ? new Date(h.ends_at).toUTCString() : null;
    lines.push(end ? `Event runs ${start} to ${end}.` : `Event starts ${start}.`);
  }

  if (setting.reg_ends_at) {
    lines.push(
      `Registration closes ${new Date(setting.reg_ends_at).toUTCString()}.`,
    );
  }

  // Team size: two separate facts, so say both rather than a vague range.
  if (h.team_min != null && h.team_size != null) {
    lines.push(
      h.team_min === h.team_size
        ? `Teams of ${h.team_size}.`
        : `Team size ${h.team_min} to ${h.team_size}.`,
    );
  } else if (h.team_size != null) {
    lines.push(`Maximum team size ${h.team_size}.`);
  }

  if (h.is_online) lines.push("Online event.");
  else if (h.city || h.country) {
    lines.push(`In person: ${[h.city, h.country].filter(Boolean).join(", ")}.`);
  }

  const themes = (h.themes ?? [])
    .map((t) => t.name)
    .filter((n): n is string => Boolean(n));
  if (themes.length > 0) lines.push(`Themes: ${themes.join(", ")}.`);

  const prizes = (h.prizes ?? [])
    .map((p) => p.name)
    .filter((n): n is string => Boolean(n));
  if (prizes.length > 0) lines.push(`Prizes: ${prizes.join(", ")}.`);

  if (setting.women_only) lines.push("Open to women participants only.");

  if (typeof h.participants_count === "number" && h.participants_count > 0) {
    lines.push(`${h.participants_count} participants registered so far.`);
  }

  // The organiser's own markdown description, last and unedited.
  if (h.desc) lines.push("", h.desc.trim());

  return lines.join("\n");
}

async function search(
  http: HttpClient,
  mode: string,
  from: number,
): Promise<DevfolioResponse> {
  const body =
    mode === "all"
      ? { from, size: PAGE_SIZE }
      : { type: mode, from, size: PAGE_SIZE };

  return http.getJson<DevfolioResponse>(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export const devfolioConnector: JobConnector = {
  meta: SOURCE_META.devfolio,

  validateBoard(boardIdentifier) {
    const value = boardIdentifier.trim();
    if (!MODES.has(value)) {
      return {
        ok: false,
        reason: `Devfolio boards select a listing mode: ${[...MODES].join(", ")}`,
      };
    }
    return { ok: true };
  },

  async probeBoard(boardIdentifier, http) {
    const data = await search(http, boardIdentifier.trim(), 0);
    const jobCount = data.hits?.total?.value ?? data.hits?.hits?.length ?? 0;
    return { ok: (data.hits?.hits?.length ?? 0) > 0, jobCount };
  },

  async fetchJobs({
    board,
    http,
    logger,
    limit,
  }: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const jobs: RawJob[] = [];
    const mode = board.boardIdentifier.trim();

    for (let from = 0; jobs.length < limit; from += PAGE_SIZE) {
      const data = await search(http, mode, from);
      const hits = data.hits?.hits ?? [];
      if (hits.length === 0) break;

      for (const hit of hits) {
        if (jobs.length >= limit) break;

        const h = hit._source;
        if (!h?.uuid || !h.name) {
          warnings.push("Skipped a Devfolio hackathon missing uuid/name");
          continue;
        }

        const url = hackathonUrl(h);
        if (!url) {
          // Without a real page there is nowhere to send an applicant, and
          // a listing that cannot be applied to is not worth creating.
          warnings.push(`Skipped "${h.name}" — no resolvable event URL`);
          continue;
        }

        const setting = h.hackathon_setting ?? {};

        const location = h.is_online
          ? "Online"
          : clean([h.city, h.country].filter(Boolean).join(", ")) ??
            clean(h.location);

        jobs.push({
          externalId: h.uuid,
          externalUrl: url,
          // An organiser-supplied apply link wins over the event page.
          applicationUrl: clean(setting.external_apply_url) ?? url,
          title: h.name.trim(),
          companyName: clean(h.hosted_by) ?? clean(h.name) ?? "Devfolio",
          location,
          city: clean(h.city),
          country: clean(h.country),
          workMode: h.is_online ? "remote" : undefined,
          // Devfolio states the type outright, so classification does not
          // have to read it out of the title.
          employmentType: clean(h.type) ?? "Hackathon",
          descriptionText: describe(h) || undefined,
          /**
           * The registration close, never the event start. They are
           * different dates and conflating them would tell someone an
           * event is still open on the morning it begins.
           */
          deadline: clean(setting.reg_ends_at) ?? undefined,
          skills: (h.themes ?? [])
            .map((t) => t.name)
            .filter((n): n is string => Boolean(n)),
          raw: h,
        });
      }

      const total = data.hits?.total?.value;
      if (typeof total === "number" && from + PAGE_SIZE >= total) break;
      if (from >= 500) {
        warnings.push("Stopped paging Devfolio at 500 records");
        break;
      }
    }

    logger.debug("devfolio fetched", { mode, count: jobs.length });

    return { jobs, warnings };
  },
};
