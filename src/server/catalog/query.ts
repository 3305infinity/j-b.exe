import { LOCATION_SCOPES, type LocationScope } from "@/lib/explore-filters";
import type { CatalogQuery } from "@/server/catalog/types";

// The scope vocabulary is defined once, in the module the browser also
// imports, so the URL the client writes is always one the server parses.
export { LOCATION_SCOPES, SCOPE_LABEL } from "@/lib/explore-filters";
export type { LocationScope } from "@/lib/explore-filters";

/**
 * The Explore filter set, parsed from URL search params.
 *
 * The governing rule: **unknown is never a match.** A listing whose stipend
 * the employer did not disclose must not satisfy a minimum-stipend filter,
 * and a listing with no stated graduation batch must not satisfy a batch
 * filter. Treating absent data as zero — or as "matches everything" — would
 * quietly show people roles they are not eligible for.
 */
export interface ExploreFilters extends CatalogQuery {
  location?: string;
  /**
   * Country names, matched exactly against the parsed `country` column.
   *
   * Distinct from `location`, which is a substring search over the
   * employer's own wording. A country filter has to be exact, or "India"
   * would match "Indiana".
   */
  countries?: string[];
  /**
   * India-first location scope, coarser than a country filter.
   *
   *  - `india`        — based in India
   *  - `remote-india` — remote **and** the employer named India
   *  - `global`       — outside India
   *  - `all`          — no location restriction
   *
   * `remote-india` never infers from the word "remote" alone; see the
   * clause in `./where` for why that distinction is load-bearing.
   */
  scope?: LocationScope;
  roleCategories?: string[];
  gradBatches?: number[];
  degrees?: string[];
  branches?: string[];
  experienceLevels?: string[];
  sources?: string[];
  /** Monthly INR floor, compared against normalised compensation. */
  minMonthlyInr?: number;
  maxMonthlyInr?: number;
  /** Only listings whose stated deadline is within N days. */
  deadlineWithinDays?: number;
  /** Only listings posted within N days. */
  postedWithinDays?: number;
  /** Only listings that explicitly require no experience. */
  noExperienceOnly?: boolean;
  /** Exclude listings with no disclosed compensation. */
  paidOnly?: boolean;
}

function list(params: URLSearchParams, key: string): string[] | undefined {
  const raw = params.get(key);
  if (!raw) return undefined;
  const values = raw.split(",").map((v) => v.trim()).filter(Boolean);
  return values.length > 0 ? values : undefined;
}

function num(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key);
  if (raw === null || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

export const MAX_LIMIT = 50;

export function parseExploreFilters(params: URLSearchParams): ExploreFilters {
  const limit = Math.min(MAX_LIMIT, Math.max(1, num(params, "limit") ?? 20));
  const offset = Math.max(0, num(params, "offset") ?? 0);

  const batches = list(params, "batch")
    ?.map(Number)
    .filter((n) => Number.isInteger(n) && n >= 2000 && n <= 2040);

  return {
    limit,
    offset,
    q: params.get("q")?.trim() || undefined,
    types: list(params, "type"),
    modes: list(params, "mode"),
    companySlug: params.get("company")?.trim() || undefined,
    requiredSkillIds: list(params, "skills"),
    sort:
      (params.get("sort") as
        | "recent"
        | "deadline"
        | "title"
        | "relevance"
        | null) ??
      undefined,
    extractedOnly: params.get("extractedOnly") === "true",

    location: params.get("loc")?.trim() || undefined,
    roleCategories: list(params, "role"),
    countries: list(params, "country"),
    scope: (() => {
      const raw = params.get("scope")?.trim();
      // An unrecognised scope is dropped rather than guessed at — a typo in
      // a shared URL should widen the results, not silently narrow them.
      return raw && (LOCATION_SCOPES as readonly string[]).includes(raw)
        ? (raw as LocationScope)
        : undefined;
    })(),
    gradBatches: batches && batches.length > 0 ? batches : undefined,
    degrees: list(params, "degree"),
    branches: list(params, "branch"),
    experienceLevels: list(params, "exp"),
    sources: list(params, "source"),
    minMonthlyInr: num(params, "minStipend"),
    maxMonthlyInr: num(params, "maxStipend"),
    deadlineWithinDays: num(params, "closing"),
    postedWithinDays: num(params, "posted"),
    noExperienceOnly: params.get("noexp") === "1",
    paidOnly: params.get("paid") === "1",
  };
}

/** Number of filters currently narrowing the result set. */
export function countActiveFilters(f: ExploreFilters): number {
  let n = 0;
  if (f.q) n++;
  if (f.location) n++;
  if (f.companySlug) n++;
  n += f.types?.length ?? 0;
  n += f.modes?.length ?? 0;
  n += f.roleCategories?.length ?? 0;
  n += f.countries?.length ?? 0;
  // "All locations" is the absence of a restriction, so it is not a filter.
  if (f.scope && f.scope !== "all") n++;
  n += f.requiredSkillIds?.length ?? 0;
  n += f.gradBatches?.length ?? 0;
  n += f.degrees?.length ?? 0;
  n += f.branches?.length ?? 0;
  n += f.experienceLevels?.length ?? 0;
  n += f.sources?.length ?? 0;
  if (f.minMonthlyInr !== undefined) n++;
  if (f.maxMonthlyInr !== undefined) n++;
  if (f.deadlineWithinDays !== undefined) n++;
  if (f.postedWithinDays !== undefined) n++;
  if (f.noExperienceOnly) n++;
  if (f.paidOnly) n++;
  if (f.extractedOnly) n++;
  return n;
}
