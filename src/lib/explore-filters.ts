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

export interface Filters {
  q: string;
  types: string[];
  modes: string[];
  roleCategories: string[];
  /** Exact country names, e.g. ["India"]. */
  countries: string[];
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
  sort: "recent" | "deadline" | "title";
}

export const EMPTY_FILTERS: Filters = {
  q: "",
  types: [],
  modes: [],
  roleCategories: [],
  countries: [],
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

