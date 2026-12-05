/**
 * Verification harness for the search/filter engine.
 *
 * It builds its own small fixture catalog rather than importing app data —
 * the product ships with an empty catalog, and a test that depended on real
 * listings would break the moment ingestion changed.
 *
 * Source fetching and normalisation are covered separately by
 * scripts/verify-ingestion.ts. Run both with `npm run verify:all`.
 */
import {
  DEFAULT_FILTERS,
  applyFilters,
  countActiveFilters,
  parseFilters,
  serializeFilters,
  sortOpportunities,
  type Filters,
} from "../src/lib/filters";
import {
  clearCatalog,
  getAllOpportunities,
  getOpportunity,
  isCatalogEmpty,
  searchOpportunities,
  setCatalog,
  upsertOpportunities,
} from "../src/lib/repository";
import { STIPEND_MAX } from "../src/lib/taxonomy";
import type { Opportunity } from "../src/lib/types";

let failures = 0;

function check(name: string, condition: boolean, detail = "") {
  if (condition) console.log(`  PASS  ${name}`);
  else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Order-independent deep equality — object key order is not meaningful. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${stable(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function f(patch: Partial<Filters>): Filters {
  return { ...DEFAULT_FILTERS, ...patch };
}

/* ------------------------------- Fixtures -------------------------------- */

function fixture(patch: Partial<Opportunity> & { id: string }): Opportunity {
  return {
    title: "Engineer",
    company: "Acme",
    companyMark: "AC",
    type: "full-time",
    roleCategory: "engineering",
    location: "Remote",
    mode: "remote",
    stipendMin: null,
    stipendMax: null,
    stipendLabel: "Not disclosed",
    skills: [],
    deadlineInDays: 30,
    postedDaysAgo: 5,
    source: "test",
    experienceLevel: "none",
    gradBatches: [],
    degrees: ["Any"],
    branches: ["Any"],
    summary: "",
    ...patch,
  };
}

const CATALOG: Opportunity[] = [
  fixture({
    id: "a",
    title: "Frontend Intern",
    company: "Northwind",
    type: "internship",
    mode: "remote",
    skills: ["React", "TypeScript"],
    stipendMin: 40_000,
    stipendMax: 60_000,
    deadlineInDays: 3,
    postedDaysAgo: 1,
    gradBatches: [2026, 2027],
    branches: ["CSE"],
    source: "LinkedIn",
    experienceLevel: "none",
  }),
  fixture({
    id: "b",
    title: "Backend Engineer",
    company: "Helio",
    type: "full-time",
    mode: "hybrid",
    skills: ["Go", "PostgreSQL"],
    stipendMin: 120_000,
    stipendMax: 180_000,
    deadlineInDays: 20,
    postedDaysAgo: 10,
    gradBatches: [2026],
    branches: ["CSE", "IT"],
    source: "Wellfound",
    experienceLevel: "entry",
    applicants: 300,
  }),
  fixture({
    id: "c",
    title: "AI Hackathon",
    company: "Devfolio",
    type: "hackathon",
    mode: "remote",
    skills: ["Python", "React"],
    stipendLabel: "$25,000 prize pool",
    deadlineInDays: 2,
    postedDaysAgo: 0,
    branches: ["Any"],
    source: "Devfolio",
    applicants: 2000,
  }),
  fixture({
    id: "d",
    title: "Research Assistant",
    company: "Vector",
    type: "research",
    mode: "onsite",
    skills: ["PyTorch"],
    stipendMin: 80_000,
    stipendMax: 90_000,
    deadlineInDays: 9999,
    postedDaysAgo: 30,
    gradBatches: [2027, 2028],
    branches: ["Mechanical"],
    source: "University portal",
    experienceLevel: "mid",
  }),
];

/* ------------------------------ Empty catalog ----------------------------- */

console.log("\nEmpty catalog (the shipped state)");
clearCatalog();
check("catalog reports empty", isCatalogEmpty());
check("getAllOpportunities returns nothing", getAllOpportunities().length === 0);
check(
  "searching an empty catalog returns nothing, not an error",
  searchOpportunities(DEFAULT_FILTERS).length === 0,
);
check("unknown id returns undefined", getOpportunity("nope") === undefined);

/* ------------------------------- Filtering -------------------------------- */

setCatalog(CATALOG);
console.log(`\nFiltering (${CATALOG.length} fixtures)`);

check(
  "no filters returns everything",
  applyFilters(CATALOG, DEFAULT_FILTERS).length === CATALOG.length,
);

const internships = applyFilters(CATALOG, f({ types: ["internship"] }));
check(
  "type filter returns only that type",
  internships.length === 1 && internships[0].id === "a",
);

const remote = applyFilters(CATALOG, f({ modes: ["remote"] }));
check("mode filter returns only remote", remote.length === 2);

check("keyword search matches skills", applyFilters(CATALOG, f({ q: "react" })).length === 2);

const twoTerms = applyFilters(CATALOG, f({ q: "frontend react" }));
check(
  "multi-term search requires every term",
  twoTerms.length === 1 && twoTerms[0].id === "a",
);

const paid = applyFilters(CATALOG, f({ minStipend: 100_000 }));
check(
  "stipend floor excludes prize-based and lower-paid",
  paid.length === 1 && paid[0].id === "b",
);

check(
  "graduation batch filter matches eligibility",
  applyFilters(CATALOG, f({ batches: [2028] })).length === 1,
);

check(
  "no-experience toggle excludes entry and mid",
  applyFilters(CATALOG, f({ noExperienceOnly: true })).every(
    (o) => o.experienceLevel === "none",
  ),
);

check(
  "deadline window excludes anything later",
  applyFilters(CATALOG, f({ deadlineWithin: 7 })).length === 2,
);

check(
  "a listing with no stated deadline is excluded by a deadline window",
  !applyFilters(CATALOG, f({ deadlineWithin: 30 })).some((o) => o.id === "d"),
);

check(
  "freshness window excludes older postings",
  applyFilters(CATALOG, f({ postedWithin: 3 })).every(
    (o) => o.postedDaysAgo <= 3,
  ),
);

check(
  'branch filter honours listings marked "Any"',
  applyFilters(CATALOG, f({ branches: ["Mechanical"] })).every(
    (o) => o.branches.includes("Any") || o.branches.includes("Mechanical"),
  ),
);

/* ---------------------------- Combined filters ---------------------------- */

console.log("\nCombined filters");

const combo = applyFilters(
  CATALOG,
  f({ types: ["internship"], modes: ["remote"], skills: ["React"] }),
);
check(
  "type + mode + skill stack (AND across dimensions)",
  combo.length === 1 && combo[0].id === "a",
);

check(
  "combining narrows rather than widens",
  combo.length <= internships.length && combo.length <= remote.length,
);

check(
  "contradictory filters return empty, not everything",
  applyFilters(CATALOG, f({ types: ["hackathon"], minStipend: 150_000 }))
    .length === 0,
);

/* ------------------------------ URL round-trip ---------------------------- */

console.log("\nURL round-trip");

const rich = f({
  q: "engineer",
  company: "Northwind",
  location: "Bengaluru",
  types: ["internship", "full-time"],
  modes: ["hybrid"],
  skills: ["React", "TypeScript"],
  batches: [2026, 2027],
  degrees: ["B.Tech"],
  branches: ["CSE"],
  experience: ["none"],
  sources: ["LinkedIn"],
  roleCategories: ["engineering"],
  minStipend: 20_000,
  maxStipend: 150_000,
  deadlineWithin: 14,
  postedWithin: 7,
  noExperienceOnly: true,
});

check(
  "every filter survives serialise → parse",
  stable(parseFilters(new URLSearchParams(serializeFilters(rich)))) ===
    stable(rich),
);

check(
  "default filters serialise to an empty query string",
  serializeFilters(DEFAULT_FILTERS) === "",
);

check(
  "active filter count counts each selected value",
  countActiveFilters(rich) === 20,
  `got ${countActiveFilters(rich)}`,
);

// Regression: Number(null) is 0, so a missing `max` once parsed as a 0 ceiling
// and hid every salaried listing.
check(
  "an empty URL parses to exactly the default filters",
  stable(parseFilters(new URLSearchParams(""))) === stable(DEFAULT_FILTERS),
);

check(
  "an empty URL returns the whole catalog",
  applyFilters(CATALOG, parseFilters(new URLSearchParams(""))).length ===
    CATALOG.length,
);

check(
  "garbage params fall back to defaults",
  stable(parseFilters(new URLSearchParams("min=abc&closing=xyz"))) ===
    stable(DEFAULT_FILTERS),
);

/* -------------------------------- Sorting --------------------------------- */

console.log("\nSorting");

const byDeadline = sortOpportunities(CATALOG, "deadline");
check(
  "closing-soonest is ascending by days left",
  byDeadline.every(
    (o, i) => i === 0 || byDeadline[i - 1].deadlineInDays <= o.deadlineInDays,
  ),
);
check(
  "a listing with no deadline sorts last",
  byDeadline[byDeadline.length - 1].id === "d",
);

const byNewest = sortOpportunities(CATALOG, "newest");
check(
  "recently-posted is ascending by days since posting",
  byNewest.every(
    (o, i) => i === 0 || byNewest[i - 1].postedDaysAgo <= o.postedDaysAgo,
  ),
);

const byStipend = sortOpportunities(CATALOG, "stipend");
check(
  "highest-stipend is descending, unknown last",
  byStipend.every(
    (o, i) =>
      i === 0 || (byStipend[i - 1].stipendMax ?? -1) >= (o.stipendMax ?? -1),
  ),
);

const byPopular = sortOpportunities(CATALOG, "popular");
check(
  "most-applicants is descending, unknown last",
  byPopular.every(
    (o, i) =>
      i === 0 || (byPopular[i - 1].applicants ?? -1) >= (o.applicants ?? -1),
  ),
);

check(
  "sorting preserves the result count",
  byDeadline.length === CATALOG.length && byStipend.length === CATALOG.length,
);

check(
  "stipend bounds are coherent across fixtures",
  CATALOG.every(
    (o) =>
      (o.stipendMin === null) === (o.stipendMax === null) &&
      (o.stipendMin === null || o.stipendMin <= o.stipendMax!) &&
      (o.stipendMax === null || o.stipendMax <= STIPEND_MAX),
  ),
);

/* ------------------------------- Repository ------------------------------- */

console.log("\nRepository");

check("setCatalog populates the store", getAllOpportunities().length === 4);
check("getOpportunity finds by id", getOpportunity("b")?.company === "Helio");

upsertOpportunities([fixture({ id: "b", company: "Helio Systems" })]);
check(
  "upsert replaces a listing with a matching id",
  getAllOpportunities().length === 4 &&
    getOpportunity("b")?.company === "Helio Systems",
);

upsertOpportunities([fixture({ id: "e", company: "New Co" })]);
check("upsert appends a new listing", getAllOpportunities().length === 5);

/* --------------------------------- Result --------------------------------- */

console.log(
  failures === 0 ? "\nAll checks passed.\n" : `\n${failures} check(s) FAILED.\n`,
);

process.exit(failures === 0 ? 0 : 1);
