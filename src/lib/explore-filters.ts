/**
 * Explore filter state — the pure half.
 *
 * Deliberately free of React and Next imports so it can be exercised by a
 * plain Node script: the URL contract between the browser and the API is
 * exactly the kind of thing that should be tested without a renderer.
 *
 * The URL is the single source of truth, so a filtered search is shareable,
 * bookmarkable and survives a reload — and the same string is handed straight
 * to the API, which does the filtering in SQL. The browser never downloads
 * the catalog to filter it locally.
 */

/**
 * India-first location scope.
 *
 * Lives here rather than beside the SQL clause because both halves need the
 * same four values: the browser writes one into the URL, the API parses it
 * back. A second copy on the server would eventually disagree, and a scope
 * the server does not recognise is silently dropped — a drift that widens
 * someone's results without telling them.
 */
export const LOCATION_SCOPES = [
  "india",
  "remote-india",
  "global",
  "all",
] as const;

export type LocationScope = (typeof LOCATION_SCOPES)[number];

export const SCOPE_LABEL: Record<LocationScope, string> = {
  india: "India",
  "remote-india": "Remote — open to India",
  global: "Global",
  all: "All locations",
};

/** Shown beneath each option, so the strictness is visible, not surprising. */
export const SCOPE_HINT: Record<LocationScope, string> = {
  india: "Based in India",
  "remote-india": "Remote roles that name India themselves",
  // An unresolved country is not evidence of being outside India, so those
  // listings sit under "All locations" rather than being swept in here.
  global: "Outside India, where the country is known",
  all: "No location restriction",
};

/**
 * The scopes a reader can actually tick.
 *
 * "all" is not one of them. In a multi-select it is not a choice but the
 * absence of one — an empty selection — and offering it as a fourth box
 * would let someone tick "All locations" *and* "India" and reasonably
 * expect something coherent back. It stays in `LOCATION_SCOPES` because
 * the panel still draws a row for it (the row that clears the others) and
 * because `?scope=all` in an older link must still parse.
 *
 * Worth knowing when reading the counts: these three do **not** add up to
 * "All locations". `india` and `global` both test a country that was
 * successfully parsed, so a listing whose country could not be resolved is
 * in neither — around 2,700 of them. Ticking all three is therefore a
 * narrower search than ticking none, which is unusual enough to be worth
 * saying out loud in the panel.
 */
export const SELECTABLE_SCOPES = ["india", "remote-india", "global"] as const;

export interface Filters {
  q: string;
  types: string[];
  modes: string[];
  roleCategories: string[];
  /** Exact country names, e.g. ["India"]. */
  countries: string[];
  /**
   * Coarse India-first location scopes, OR-ed together: any of "india",
   * "remote-india", "global". Empty means no location restriction.
   *
   * Distinct from `countries`, which matches the parsed country exactly.
   * This also expresses "remote, and the employer named India", which no
   * country value can — a remote listing has no country of its own.
   */
  scopes: string[];
  location: string;
  /** Company *slug*, not its display name — the API filters on slug. */
  company: string;
  skills: string[];
  batches: number[];
  degrees: string[];
  branches: string[];
  experienceLevels: string[];
  sources: string[];
  minStipend: number | null;
  maxStipend: number | null;
  closingWithinDays: number | null;
  postedWithinDays: number | null;
  noExperienceOnly: boolean;
  paidOnly: boolean;
  /**
   * `relevance` only means anything alongside a query.
   *
   * It was already the implicit ordering when someone searched and had
   * not chosen a sort; naming it lets them come back to it after sorting
   * by deadline without clearing the search. With no query there is
   * nothing to be relevant to, so the option is not offered and the
   * server falls back to `recent`.
   */
  sort: "recent" | "deadline" | "title" | "relevance";
}

export const EMPTY_FILTERS: Filters = {
  q: "",
  types: [],
  modes: [],
  roleCategories: [],
  countries: [],
  scopes: [],
  location: "",
  company: "",
  skills: [],
  batches: [],
  degrees: [],
  branches: [],
  experienceLevels: [],
  sources: [],
  minStipend: null,
  maxStipend: null,
  closingWithinDays: null,
  postedWithinDays: null,
  noExperienceOnly: false,
  paidOnly: false,
  sort: "recent",
};

/** URL key for each filter. Kept beside the parser so they cannot drift. */
const KEYS = {
  q: "q",
  types: "type",
  modes: "mode",
  roleCategories: "role",
  countries: "country",
  scope: "scope",
  location: "loc",
  company: "company",
  skills: "skills",
  batches: "batch",
  degrees: "degree",
  branches: "branch",
  experienceLevels: "exp",
  sources: "source",
  minStipend: "minStipend",
  maxStipend: "maxStipend",
  closingWithinDays: "closing",
  postedWithinDays: "posted",
  noExperienceOnly: "noexp",
  paidOnly: "paid",
  sort: "sort",
} as const;

function list(params: URLSearchParams, key: string): string[] {
  const raw = params.get(key);
  return raw ? raw.split(",").map((v) => v.trim()).filter(Boolean) : [];
}

function num(params: URLSearchParams, key: string): number | null {
  const raw = params.get(key);
  if (raw === null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function parseFilters(params: URLSearchParams): Filters {
  return {
    q: params.get(KEYS.q) ?? "",
    types: list(params, KEYS.types),
    modes: list(params, KEYS.modes),
    roleCategories: list(params, KEYS.roleCategories),
    countries: list(params, KEYS.countries),
    /*
     * A value the server does not recognise is dropped rather than guessed
     * at. That includes the legacy `scope=all`, which becomes an empty
     * selection — the same breadth it always meant, so old links still
     * open on the same results.
     */
    scopes: list(params, KEYS.scope).filter((s) =>
      (SELECTABLE_SCOPES as readonly string[]).includes(s),
    ),
    location: params.get(KEYS.location) ?? "",
    company: params.get(KEYS.company) ?? "",
    skills: list(params, KEYS.skills),
    batches: list(params, KEYS.batches)
      .map(Number)
      .filter((n) => Number.isInteger(n)),
    degrees: list(params, KEYS.degrees),
    branches: list(params, KEYS.branches),
    experienceLevels: list(params, KEYS.experienceLevels),
    sources: list(params, KEYS.sources),
    minStipend: num(params, KEYS.minStipend),
    maxStipend: num(params, KEYS.maxStipend),
    closingWithinDays: num(params, KEYS.closingWithinDays),
    postedWithinDays: num(params, KEYS.postedWithinDays),
    noExperienceOnly: params.get(KEYS.noExperienceOnly) === "1",
    paidOnly: params.get(KEYS.paidOnly) === "1",
    sort: (params.get(KEYS.sort) as Filters["sort"]) || "recent",
  };
}

/** Only non-default values are written, which keeps the address bar readable. */
export function serializeFilters(f: Filters): string {
  const p = new URLSearchParams();

  if (f.q.trim()) p.set(KEYS.q, f.q.trim());
  if (f.location.trim()) p.set(KEYS.location, f.location.trim());
  if (f.company.trim()) p.set(KEYS.company, f.company.trim());

  if (f.types.length) p.set(KEYS.types, f.types.join(","));
  if (f.modes.length) p.set(KEYS.modes, f.modes.join(","));
  if (f.roleCategories.length)
    p.set(KEYS.roleCategories, f.roleCategories.join(","));
  if (f.countries.length) p.set(KEYS.countries, f.countries.join(","));
  // An empty selection is the default breadth, so it stays out of the URL.
  if (f.scopes.length) p.set(KEYS.scope, f.scopes.join(","));
  if (f.skills.length) p.set(KEYS.skills, f.skills.join(","));
  if (f.batches.length) p.set(KEYS.batches, f.batches.join(","));
  if (f.degrees.length) p.set(KEYS.degrees, f.degrees.join(","));
  if (f.branches.length) p.set(KEYS.branches, f.branches.join(","));
  if (f.experienceLevels.length)
    p.set(KEYS.experienceLevels, f.experienceLevels.join(","));
  if (f.sources.length) p.set(KEYS.sources, f.sources.join(","));

  if (f.minStipend !== null) p.set(KEYS.minStipend, String(f.minStipend));
  if (f.maxStipend !== null) p.set(KEYS.maxStipend, String(f.maxStipend));
  if (f.closingWithinDays !== null)
    p.set(KEYS.closingWithinDays, String(f.closingWithinDays));
  if (f.postedWithinDays !== null)
    p.set(KEYS.postedWithinDays, String(f.postedWithinDays));

  if (f.noExperienceOnly) p.set(KEYS.noExperienceOnly, "1");
  if (f.paidOnly) p.set(KEYS.paidOnly, "1");
  if (f.sort !== "recent") p.set(KEYS.sort, f.sort);

  return p.toString();
}

export function countActiveFilters(f: Filters): number {
  let n = 0;
  if (f.q.trim()) n++;
  if (f.location.trim()) n++;
  if (f.company.trim()) n++;
  n += f.types.length;
  n += f.modes.length;
  n += f.roleCategories.length;
  n += f.countries.length;
  n += f.scopes.length;
  n += f.skills.length;
  n += f.batches.length;
  n += f.degrees.length;
  n += f.branches.length;
  n += f.experienceLevels.length;
  n += f.sources.length;
  if (f.minStipend !== null) n++;
  if (f.maxStipend !== null) n++;
  if (f.closingWithinDays !== null) n++;
  if (f.postedWithinDays !== null) n++;
  if (f.noExperienceOnly) n++;
  if (f.paidOnly) n++;
  return n;
}

