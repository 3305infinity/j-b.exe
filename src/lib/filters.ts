import { STIPEND_MAX, TYPE_META } from "@/lib/taxonomy";
import type {
  ExperienceLevel,
  Opportunity,
  OpportunityType,
  RoleCategory,
  WorkMode,
} from "@/lib/types";

export interface Filters {
  q: string;
  types: OpportunityType[];
  company: string;
  roleCategories: RoleCategory[];
  skills: string[];
  location: string;
  modes: WorkMode[];
  batches: number[];
  degrees: string[];
  branches: string[];
  minStipend: number;
  maxStipend: number;
  experience: ExperienceLevel[];
  /** Only show listings closing within N days. */
  deadlineWithin: number | null;
  sources: string[];
  /** Only show listings posted within N days. */
  postedWithin: number | null;
  noExperienceOnly: boolean;
}

export const DEFAULT_FILTERS: Filters = {
  q: "",
  types: [],
  company: "",
  roleCategories: [],
  skills: [],
  location: "",
  modes: [],
  batches: [],
  degrees: [],
  branches: [],
  minStipend: 0,
  maxStipend: STIPEND_MAX,
  experience: [],
  deadlineWithin: null,
  sources: [],
  postedWithin: null,
  noExperienceOnly: false,
};

export type SortKey =
  | "relevance"
  | "deadline"
  | "newest"
  | "stipend"
  | "popular";

export const SORTS: { value: SortKey; label: string }[] = [
  { value: "relevance", label: "Most relevant" },
  { value: "deadline", label: "Closing soonest" },
  { value: "newest", label: "Recently posted" },
  { value: "stipend", label: "Highest stipend" },
  { value: "popular", label: "Most applicants" },
];

/* -------------------------------------------------------------------------- */
/*                              URL serialisation                             */
/* -------------------------------------------------------------------------- */

/**
 * Filters live in the URL so a filtered view can be linked, bookmarked and
 * restored on reload. Only non-default values are written, which keeps the
 * address bar readable.
 */
export function serializeFilters(
  filters: Filters,
  sort: SortKey = "relevance",
): string {
  const p = new URLSearchParams();

  if (filters.q.trim()) p.set("q", filters.q.trim());
  if (filters.company.trim()) p.set("company", filters.company.trim());
  if (filters.location.trim()) p.set("loc", filters.location.trim());

  if (filters.types.length) p.set("type", filters.types.join(","));
  if (filters.roleCategories.length)
    p.set("cat", filters.roleCategories.join(","));
  if (filters.skills.length) p.set("skills", filters.skills.join(","));
  if (filters.modes.length) p.set("mode", filters.modes.join(","));
  if (filters.batches.length) p.set("batch", filters.batches.join(","));
  if (filters.degrees.length) p.set("degree", filters.degrees.join(","));
  if (filters.branches.length) p.set("branch", filters.branches.join(","));
  if (filters.experience.length) p.set("exp", filters.experience.join(","));
  if (filters.sources.length) p.set("source", filters.sources.join(","));

  if (filters.minStipend > 0) p.set("min", String(filters.minStipend));
  if (filters.maxStipend < STIPEND_MAX) p.set("max", String(filters.maxStipend));

  if (filters.deadlineWithin) p.set("closing", String(filters.deadlineWithin));
  if (filters.postedWithin) p.set("posted", String(filters.postedWithin));
  if (filters.noExperienceOnly) p.set("noexp", "1");

  if (sort !== "relevance") p.set("sort", sort);

  return p.toString();
}

function list(value: string | null): string[] {
  return value ? value.split(",").filter(Boolean) : [];
}

function numberList(value: string | null): number[] {
  return list(value)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

function int(value: string | null, fallback: number): number {
  // `Number(null)` is 0, not NaN — so a missing param has to be rejected
  // before the finite check, or an absent `max` would parse as a 0 ceiling
  // and filter out every salaried listing.
  if (value === null || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function parseFilters(params: URLSearchParams): Filters {
  return {
    q: params.get("q") ?? "",
    company: params.get("company") ?? "",
    location: params.get("loc") ?? "",
    types: list(params.get("type")) as OpportunityType[],
    roleCategories: list(params.get("cat")) as RoleCategory[],
    skills: list(params.get("skills")),
    modes: list(params.get("mode")) as WorkMode[],
    batches: numberList(params.get("batch")),
    degrees: list(params.get("degree")),
    branches: list(params.get("branch")),
    experience: list(params.get("exp")) as ExperienceLevel[],
    sources: list(params.get("source")),
    minStipend: int(params.get("min"), 0),
    maxStipend: int(params.get("max"), STIPEND_MAX),
    deadlineWithin: params.get("closing")
      ? int(params.get("closing"), 0) || null
      : null,
    postedWithin: params.get("posted")
      ? int(params.get("posted"), 0) || null
      : null,
    noExperienceOnly: params.get("noexp") === "1",
  };
}

export function parseSort(params: URLSearchParams): SortKey {
  const value = params.get("sort");
  return SORTS.some((s) => s.value === value)
    ? (value as SortKey)
    : "relevance";
}

/* -------------------------------------------------------------------------- */
/*                                  Matching                                  */
/* -------------------------------------------------------------------------- */

/** Free-text match across the fields someone would actually type. */
export function matchesQuery(o: Opportunity, q: string): boolean {
  if (!q.trim()) return true;

  const haystack = [
    o.title,
    o.company,
    o.location,
    o.summary,
    TYPE_META[o.type].label,
    ...o.skills,
  ]
    .join(" ")
    .toLowerCase();

  // Every whitespace-separated term must appear somewhere.
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term));
}

const overlaps = <T,>(a: T[], b: T[]) => a.some((x) => b.includes(x));

/** Eligibility lists may contain "Any", which matches every selection. */
const eligible = (listed: string[], selected: string[]) =>
  selected.length === 0 ||
  listed.includes("Any") ||
  overlaps(listed, selected);

export function matchesFilters(o: Opportunity, f: Filters): boolean {
  if (!matchesQuery(o, f.q)) return false;

  if (f.company.trim()) {
    if (!o.company.toLowerCase().includes(f.company.trim().toLowerCase()))
      return false;
  }

  if (f.location.trim()) {
    if (!o.location.toLowerCase().includes(f.location.trim().toLowerCase()))
      return false;
  }

  if (f.types.length && !f.types.includes(o.type)) return false;
  if (f.modes.length && !f.modes.includes(o.mode)) return false;
  if (f.roleCategories.length && !f.roleCategories.includes(o.roleCategory))
    return false;
  if (f.sources.length && !f.sources.includes(o.source)) return false;

  if (f.skills.length && !overlaps(o.skills, f.skills)) return false;
  if (f.batches.length && !overlaps(o.gradBatches, f.batches)) return false;
  if (!eligible(o.degrees, f.degrees)) return false;
  if (!eligible(o.branches, f.branches)) return false;

  if (f.experience.length && !f.experience.includes(o.experienceLevel))
    return false;
  if (f.noExperienceOnly && o.experienceLevel !== "none") return false;

  // Prize-based listings have no stipend, so they drop out once a floor is set.
  if (f.minStipend > 0) {
    if (o.stipendMax === null || o.stipendMax < f.minStipend) return false;
  }
  if (f.maxStipend < STIPEND_MAX) {
    if (o.stipendMin !== null && o.stipendMin > f.maxStipend) return false;
  }

  if (f.deadlineWithin !== null && o.deadlineInDays > f.deadlineWithin)
    return false;
  if (f.postedWithin !== null && o.postedDaysAgo > f.postedWithin) return false;

  return true;
}

export function applyFilters(
  list: Opportunity[],
  filters: Filters,
): Opportunity[] {
  return list.filter((o) => matchesFilters(o, filters));
}

/* -------------------------------------------------------------------------- */
/*                                   Sorting                                  */
/* -------------------------------------------------------------------------- */

export function sortOpportunities(
  list: Opportunity[],
  sort: SortKey,
): Opportunity[] {
  const next = [...list];

  switch (sort) {
    case "deadline":
      return next.sort((a, b) => a.deadlineInDays - b.deadlineInDays);
    case "newest":
      return next.sort((a, b) => a.postedDaysAgo - b.postedDaysAgo);
    case "stipend":
      return next.sort((a, b) => (b.stipendMax ?? -1) - (a.stipendMax ?? -1));
    case "popular":
      return next.sort((a, b) => (b.applicants ?? -1) - (a.applicants ?? -1));
    case "relevance":
    default:
      // Featured first, then trending, then freshest.
      return next.sort(
        (a, b) =>
          Number(!!b.featured) - Number(!!a.featured) ||
          Number(!!b.trending) - Number(!!a.trending) ||
          a.postedDaysAgo - b.postedDaysAgo,
      );
  }
}

/* -------------------------------------------------------------------------- */
/*                               Active filters                               */
/* -------------------------------------------------------------------------- */

export function countActiveFilters(f: Filters): number {
  let n = 0;
  if (f.q.trim()) n++;
  if (f.company.trim()) n++;
  if (f.location.trim()) n++;
  n += f.types.length;
  n += f.roleCategories.length;
  n += f.skills.length;
  n += f.modes.length;
  n += f.batches.length;
  n += f.degrees.length;
  n += f.branches.length;
  n += f.experience.length;
  n += f.sources.length;
  if (f.minStipend > 0) n++;
  if (f.maxStipend < STIPEND_MAX) n++;
  if (f.deadlineWithin !== null) n++;
  if (f.postedWithin !== null) n++;
  if (f.noExperienceOnly) n++;
  return n;
}

export function hasActiveFilters(f: Filters): boolean {
  return countActiveFilters(f) > 0;
}
