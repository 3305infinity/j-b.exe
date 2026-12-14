/**
 * Verification harness for the search and filter layer.
 *
 * Filtering moved from an in-browser array scan to SQL, so this suite tests
 * what now runs: the URL parser the API uses, the Prisma `where` clause it
 * builds, and the client-side filter state that produces those URLs.
 *
 * The clause assertions are the important half. They encode the one rule that
 * is easy to break and hard to notice:
 *
 *   **Unknown is never a match.** A listing whose employer disclosed no
 *   stipend must not satisfy a stipend floor, and one with no stated deadline
 *   must not satisfy a "closing within N days" filter. The failure mode is
 *   silent — the user sees more results and assumes they qualify.
 *
 * Run with `npm run verify`. No database is required; `buildWhere` is pure.
 */
import {
  EMPTY_FILTERS,
  countActiveFilters as countClientFilters,
  parseFilters,
  serializeFilters,
  type Filters,
} from "../src/lib/explore-filters";
import { detectScript, scriptLabel } from "../src/lib/script";
import { resolveCountry } from "../src/server/ingestion/country";
import { buildWhere } from "../src/server/catalog/where";
import {
  MAX_LIMIT,
  countActiveFilters,
  parseExploreFilters,
} from "../src/server/catalog/query";

let failures = 0;

function check(name: string, condition: boolean, detail = "") {
  if (condition) console.log(`  PASS  ${name}`);
  else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

function params(query: string): URLSearchParams {
  return new URLSearchParams(query);
}

/** Flattens the AND array so a test can look for one specific condition. */
/**
 * Every condition in the clause, with nested `AND`s flattened.
 *
 * A nested AND is logically flat, so flattening loses nothing — and it is
 * needed because a scope now builds one self-contained clause rather than
 * pushing its parts onto the top level. `OR` is deliberately *not*
 * flattened: an alternative is not a requirement, and collapsing the two
 * would let a test pass on a clause that merely mentions a condition
 * somewhere rather than demanding it.
 */
function conditions(where: ReturnType<typeof buildWhere>): unknown[] {
  const out: unknown[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const and = (node as { AND?: unknown }).AND;
    if (Array.isArray(and)) {
      for (const child of and) {
        out.push(child);
        walk(child);
      }
    }
  };
  walk(where);
  return out;
}

function find(
  where: ReturnType<typeof buildWhere>,
  predicate: (c: Record<string, never>) => boolean,
): Record<string, never> | undefined {
  return conditions(where).find((c) =>
    predicate(c as Record<string, never>),
  ) as Record<string, never> | undefined;
}

/* -------------------------------------------------------------------------- */

section("Server-side URL parsing");
{
  const f = parseExploreFilters(
    params(
      "q=engineer&type=INTERNSHIP,FULL_TIME&mode=REMOTE&loc=Bengaluru" +
        "&company=vercel&skills=react,typescript&batch=2027,2028" +
        "&degree=B.Tech&branch=CSE&exp=NONE&source=greenhouse" +
        "&minStipend=40000&maxStipend=90000&closing=14&posted=7" +
        "&noexp=1&paid=1&role=ENGINEERING&sort=deadline&limit=30&offset=60",
    ),
  );

  check("q parsed", f.q === "engineer");
  check("types parsed", f.types?.join(",") === "INTERNSHIP,FULL_TIME");
  check("modes parsed", f.modes?.join(",") === "REMOTE");
  check("location parsed", f.location === "Bengaluru");
  check("companySlug parsed", f.companySlug === "vercel");
  check("skills parsed", f.requiredSkillIds?.join(",") === "react,typescript");
  check("batches parsed as numbers", f.gradBatches?.join(",") === "2027,2028");
  check("degrees parsed", f.degrees?.join(",") === "B.Tech");
  check("branches parsed", f.branches?.join(",") === "CSE");
  check("experience parsed", f.experienceLevels?.join(",") === "NONE");
  check("sources parsed", f.sources?.join(",") === "greenhouse");
  check("role categories parsed", f.roleCategories?.join(",") === "ENGINEERING");
  check("minStipend parsed", f.minMonthlyInr === 40000);
  check("maxStipend parsed", f.maxMonthlyInr === 90000);
  check("closing parsed", f.deadlineWithinDays === 14);
  check("posted parsed", f.postedWithinDays === 7);
  check("noexp parsed", f.noExperienceOnly === true);
  check("paidOnly parsed", f.paidOnly === true);
  check("sort parsed", f.sort === "deadline");
  check("limit parsed", f.limit === 30);
  check("offset parsed", f.offset === 60);
}

{
  // The regression that motivated this test: `Number(null)` is 0, so a missing
  // parameter once parsed as a maximum stipend of ₹0 and hid every salaried
  // listing in the catalog.
  const f = parseExploreFilters(params("q=react"));
  check("absent minStipend is undefined, not 0", f.minMonthlyInr === undefined);
  check("absent maxStipend is undefined, not 0", f.maxMonthlyInr === undefined);
  check("absent closing is undefined", f.deadlineWithinDays === undefined);
  check("absent batch is undefined", f.gradBatches === undefined);

  const empty = parseExploreFilters(params("minStipend=&batch=&type="));
  check("empty minStipend is undefined", empty.minMonthlyInr === undefined);
  check("empty batch is undefined", empty.gradBatches === undefined);
  check("empty type list is undefined", empty.types === undefined);
}

{
  const f = parseExploreFilters(params("limit=5000&offset=-20"));
  check("limit is capped", f.limit === MAX_LIMIT, `got ${f.limit}`);
  check("offset cannot go negative", f.offset === 0);

  const tiny = parseExploreFilters(params("limit=0"));
  check("limit has a floor of 1", tiny.limit === 1);
}

{
  // A graduation batch outside a plausible range is dropped rather than
  // passed to the database as a filter that can never match.
  const f = parseExploreFilters(params("batch=1066,2027,9999"));
  check("implausible batches dropped", f.gradBatches?.join(",") === "2027");

  const allBad = parseExploreFilters(params("batch=1066"));
  check(
    "a batch list with nothing valid becomes undefined",
    allBad.gradBatches === undefined,
  );
}

check(
  "active filter count matches what was set",
  countActiveFilters(parseExploreFilters(params("q=a&type=INTERNSHIP&paid=1"))) ===
    3,
);

/* -------------------------------------------------------------------------- */

section("Clause construction — unknown is never a match");
{
  const where = buildWhere(parseExploreFilters(params("minStipend=25000")));
  const clause = find(where, (c) => "intelligence" in c);
  const intel = clause?.intelligence as
    | { compensationKind?: string; monthlyInrMax?: { not?: unknown; gte?: number } }
    | undefined;

  check(
    "a stipend floor requires disclosed pay",
    intel?.compensationKind === "PAID",
    JSON.stringify(intel),
  );
  check(
    "a stipend floor excludes null stipends",
    intel?.monthlyInrMax?.not === null,
    JSON.stringify(intel?.monthlyInrMax),
  );
  check("a stipend floor compares the stated figure", intel?.monthlyInrMax?.gte === 25000);
}

{
  const where = buildWhere(parseExploreFilters(params("maxStipend=80000")));
  const intel = find(where, (c) => "intelligence" in c)?.intelligence as
    | { compensationKind?: string; monthlyInrMin?: { not?: unknown; lte?: number } }
    | undefined;

  check("a stipend ceiling requires disclosed pay", intel?.compensationKind === "PAID");
  check("a stipend ceiling excludes null stipends", intel?.monthlyInrMin?.not === null);
}

{
  const where = buildWhere(parseExploreFilters(params("closing=7")));
  const clause = find(where, (c) => "deadline" in c)?.deadline as
    | { not?: unknown; lte?: Date }
    | undefined;

  check("a closing filter excludes undated listings", clause?.not === null);
  check("a closing filter sets an upper bound", clause?.lte instanceof Date);
}

{
  const where = buildWhere(parseExploreFilters(params("posted=3")));
  const clause = find(where, (c) => "postedAt" in c)?.postedAt as
    | { not?: unknown; gte?: Date }
    | undefined;

  check("a freshness filter excludes undated listings", clause?.not === null);
  check("a freshness filter sets a lower bound", clause?.gte instanceof Date);
}

{
  const where = buildWhere(parseExploreFilters(params("paid=1")));
  const intel = find(where, (c) => "intelligence" in c)?.intelligence as
    | { compensationKind?: string }
    | undefined;
  check(
    "paid-only means explicitly PAID, not merely non-unpaid",
    intel?.compensationKind === "PAID",
  );
}

{
  // "Any" is the one honest exception: a listing that says it accepts any
  // degree really does match every selection.
  const where = buildWhere(parseExploreFilters(params("degree=B.Tech&branch=CSE")));
  const degreeClause = find(
    where,
    (c) => "intelligence" in c && "degrees" in (c.intelligence ?? {}),
  )?.intelligence as { degrees?: { hasSome?: string[] } } | undefined;
  const branchClause = find(
    where,
    (c) => "intelligence" in c && "branches" in (c.intelligence ?? {}),
  )?.intelligence as { branches?: { hasSome?: string[] } } | undefined;

  check(
    'degree filter includes "Any"',
    degreeClause?.degrees?.hasSome?.includes("Any") === true,
  );
  check(
    "degree filter keeps the requested degree",
    degreeClause?.degrees?.hasSome?.includes("B.Tech") === true,
  );
  check(
    'branch filter includes "Any"',
    branchClause?.branches?.hasSome?.includes("Any") === true,
  );
}

{
  // Graduation batch is deliberately NOT given an "Any" escape hatch: a
  // listing that never named a batch has not said anyone is eligible.
  const where = buildWhere(parseExploreFilters(params("batch=2027")));
  const intel = find(where, (c) => "intelligence" in c)?.intelligence as
    | { gradBatches?: { hasSome?: number[] } }
    | undefined;

  check(
    "batch filter matches only stated batches",
    intel?.gradBatches?.hasSome?.join(",") === "2027",
  );
}

{
  // Inferred skills are advisory. Filtering on them would turn our guess into
  // the employer's requirement.
  const where = buildWhere(parseExploreFilters(params("skills=react,go")));
  const skillClauses = conditions(where).filter(
    (c) => "intelligence" in (c as object) && "skills" in ((c as never)["intelligence"] ?? {}),
  ) as { intelligence: { skills: { some: { skillId: string; requirement: { in: string[] } } } } }[];

  check("one clause per skill, so they AND", skillClauses.length === 2);
  check(
    "skill filters never match INFERRED",
    skillClauses.every(
      (c) => !c.intelligence.skills.some.requirement.in.includes("INFERRED"),
    ),
  );
  check(
    "skill filters accept REQUIRED and PREFERRED",
    skillClauses.every(
      (c) =>
        c.intelligence.skills.some.requirement.in.includes("REQUIRED") &&
        c.intelligence.skills.some.requirement.in.includes("PREFERRED"),
    ),
  );
}

{
  const where = buildWhere(parseExploreFilters(params("")));
  const lifecycle = find(where, (c) => "lifecycle" in c)?.lifecycle as
    | { in?: string[] }
    | undefined;

  check(
    "closed and expired listings are hidden by default",
    lifecycle?.in?.includes("CLOSED") !== true &&
      lifecycle?.in?.includes("EXPIRED") !== true,
    JSON.stringify(lifecycle),
  );
  check(
    "active listings are visible by default",
    lifecycle?.in?.includes("ACTIVE") === true,
  );
}

{
  const where = buildWhere(parseExploreFilters(params("q=rust")));
  const or = find(where, (c) => "OR" in c)?.OR as unknown[] | undefined;
  check("free text searches several columns", (or?.length ?? 0) >= 3);
}

/* -------------------------------------------------------------------------- */

/**
 * Location scope.
 *
 * The one worth guarding is `remote-india`. "Remote" is not evidence that an
 * employer will hire from India — plenty of remote roles are remote within
 * one country or one right-to-work area. If the mode clause alone ever
 * satisfied this scope, the product would be telling Indian users they can
 * apply to roles they cannot, which is the same failure as inventing an
 * eligibility verdict. So the clause must always pair the mode with stated
 * India evidence.
 */
section("Location scope");
{
  const where = buildWhere(parseExploreFilters(params("scope=india")));
  check(
    "India scope matches the parsed country exactly",
    find(where, (c) => c.country === ("India" as never)) !== undefined,
  );
}

{
  const where = buildWhere(parseExploreFilters(params("scope=remote-india")));
  const mode = find(where, (c) => "mode" in c);
  const evidence = find(where, (c) => {
    const or = (c as { OR?: unknown[] }).OR;
    return Array.isArray(or) && JSON.stringify(or).includes("india");
  });

  check("remote-India scope requires the remote mode", mode !== undefined);
  check(
    "remote-India scope also requires stated India evidence",
    evidence !== undefined,
    "a remote listing that never names India must not match",
  );
}

{
  const where = buildWhere(parseExploreFilters(params("scope=global")));
  const not = find(where, (c) => "NOT" in c);
  check(
    "global scope excludes India rather than everything",
    JSON.stringify(not) === JSON.stringify({ NOT: { country: "India" } }),
    JSON.stringify(not),
  );
}

{
  const all = buildWhere(parseExploreFilters(params("scope=all")));
  const none = buildWhere(parseExploreFilters(params("")));
  check(
    "all-locations adds no clause",
    JSON.stringify(all) === JSON.stringify(none),
  );

  // A typo in a shared URL should widen the results, not silently narrow
  // them to something nobody chose.
  const typo = parseExploreFilters(params("scope=indai"));
  check("an unrecognised scope is dropped, not guessed", typo.scopes === undefined);
  check(
    "an unrecognised scope adds no clause",
    JSON.stringify(buildWhere(typo)) === JSON.stringify(none),
  );

  // A typo alongside a real value must not take the real one down with it.
  const mixed = parseExploreFilters(params("scope=india,indai"));
  check(
    "a typo beside a real scope keeps the real one",
    JSON.stringify(mixed.scopes) === JSON.stringify(["india"]),
    JSON.stringify(mixed.scopes),
  );
}

{
  const f = parseExploreFilters(params("scope=india"));
  check("a scope counts as one active filter", countActiveFilters(f) === 1);
  check(
    "two scopes count as two active filters",
    countActiveFilters(parseExploreFilters(params("scope=india,global"))) === 2,
  );
  check(
    "all-locations is not counted as a filter",
    countActiveFilters(parseExploreFilters(params("scope=all"))) === 0,
  );
}

{
  // The browser and the API have to agree on the vocabulary, or a scope the
  // user picked would be dropped on arrival.
  for (const scope of ["india", "remote-india", "global"]) {
    const serialized = serializeFilters({ ...EMPTY_FILTERS, scopes: [scope] });
    const server = parseExploreFilters(new URLSearchParams(serialized));
    check(
      `client scope "${scope}" survives the trip to the server parser`,
      JSON.stringify(server.scopes) === JSON.stringify([scope]),
      serialized,
    );
  }

  const several = serializeFilters({
    ...EMPTY_FILTERS,
    scopes: ["india", "remote-india"],
  });
  check(
    "several scopes travel as one comma-separated key",
    several === "scope=india%2Cremote-india",
    several,
  );
  check(
    "and come back as both",
    JSON.stringify(
      parseExploreFilters(new URLSearchParams(several)).scopes,
    ) === JSON.stringify(["india", "remote-india"]),
  );

  const allScope = serializeFilters({ ...EMPTY_FILTERS, scopes: [] });
  check(
    "all-locations is left out of the URL",
    allScope === "",
    allScope,
  );

  /*
   * An older shared link said `scope=all`, which meant no restriction.
   * It has to keep meaning that rather than becoming an unknown value.
   */
  const legacy = parseExploreFilters(params("scope=all"));
  check("a legacy scope=all link still means no restriction", legacy.scopes === undefined);
}

{
  /*
   * Several scopes are a union. The guard that matters is that
   * `remote-india`'s two halves stay welded: if "remote" leaked out of its
   * clause it would apply to every other selected scope too, turning
   * "India or remote-open-to-India" into "remote India only".
   */
  const both = buildWhere(parseExploreFilters(params("scope=india,remote-india")));
  const json = JSON.stringify(both);
  check(
    "two scopes produce one OR, not two ANDs",
    json.includes('"OR"'),
  );
  const topLevel = (both.AND as unknown[]) ?? [];
  const remoteAtTopLevel = topLevel.some(
    (c) => JSON.stringify(c) === JSON.stringify({ mode: "REMOTE" }),
  );
  check(
    "remote stays inside its own scope rather than applying to all of them",
    !remoteAtTopLevel,
  );

  // One scope should look exactly as it did before multi-select existed.
  const single = buildWhere(parseExploreFilters(params("scope=india")));
  check(
    "a single scope adds no needless OR wrapper",
    !JSON.stringify(single).includes('"OR"'),
  );
}

/* -------------------------------------------------------------------------- */

section("Client filter state");
{
  const original: Filters = {
    ...EMPTY_FILTERS,
    q: "backend engineer",
    types: ["INTERNSHIP"],
    modes: ["REMOTE"],
    roleCategories: ["ENGINEERING"],
    location: "Pune",
    company: "vercel",
    skills: ["react"],
    batches: [2027],
    degrees: ["B.Tech"],
    branches: ["CSE"],
    experienceLevels: ["NONE"],
    sources: ["greenhouse"],
    minStipend: 30000,
    maxStipend: 90000,
    closingWithinDays: 14,
    postedWithinDays: 7,
    noExperienceOnly: true,
    paidOnly: true,
    sort: "deadline",
  };

  const round = parseFilters(new URLSearchParams(serializeFilters(original)));
  check(
    "filters survive a URL round trip",
    JSON.stringify(round) === JSON.stringify(original),
    JSON.stringify(round),
  );
}

{
  const qs = serializeFilters(EMPTY_FILTERS);
  check("default filters produce an empty query string", qs === "", qs);
}

{
  // Null and zero must stay distinct: "no floor" and "a floor of ₹0" are
  // different searches, and conflating them is how a filter starts excluding
  // listings the user never asked to exclude.
  const withZero = serializeFilters({ ...EMPTY_FILTERS, minStipend: 0 });
  check("an explicit ₹0 floor is written to the URL", withZero === "minStipend=0");

  const parsed = parseFilters(new URLSearchParams("minStipend=0"));
  check("an explicit ₹0 floor parses back as 0", parsed.minStipend === 0);

  const absent = parseFilters(new URLSearchParams(""));
  check("an absent floor parses as null", absent.minStipend === null);
}

{
  const f = parseFilters(
    new URLSearchParams("q=a&type=INTERNSHIP,FULL_TIME&paid=1&sort=title"),
  );
  check("client active count sums list entries", countClientFilters(f) === 4);
  check("sort is not counted as a filter", f.sort === "title");
}

{
  const serialized = serializeFilters({
    ...EMPTY_FILTERS,
    types: ["INTERNSHIP"],
    batches: [2027, 2028],
  });
  const server = parseExploreFilters(new URLSearchParams(serialized));

  check(
    "client URLs are readable by the server parser",
    server.types?.join(",") === "INTERNSHIP" &&
      server.gradBatches?.join(",") === "2027,2028",
    serialized,
  );
}

/* -------------------------------------------------------------------------- */

/**
 * Country resolution.
 *
 * The country filter matches exactly, so an un-expanded ISO code is not a
 * cosmetic flaw — it is a second bucket for a country that already has one.
 * The live facet really did read `India: 172`, `in: 285`, `IN: 266`, and the
 * filter returned a quarter of the listings it should have. Nothing errors
 * when that happens, which is why it needs a test rather than vigilance.
 */
console.log("\nCountry resolution");

/** [location, explicit, expected] */
const COUNTRY_CASES: [string | null, string | null, string | null][] = [
  // Codes that were each splitting a country into two buckets.
  [null, "in", "India"],
  [null, "IN", "India"],
  [null, "gb", "United Kingdom"],
  [null, "hu", "Hungary"],
  [null, "LU", "Luxembourg"],
  // Spellings of one country must converge on one name.
  [null, "USA", "United States"],
  [null, "us", "United States"],
  [null, "United States", "United States"],
  // Parsed out of the employer's own location text.
  ["Bengaluru, India", null, "India"],
  ["Milan, Italy", null, "Italy"],
  ["Mumbai", null, "India"],
  // A two-letter token loose in location text is a state or an
  // abbreviation far more often than a country, so it is never read as
  // one — "li" is a valid ISO code (Liechtenstein) and must still not
  // match here.
  ["Ho Chi Minh city, li", null, null],
  ["Austin, TX", null, "United States"],
  // The "US-WA-Bellevue" shape some ATS boards publish: ISO 3166-2 in all
  // but name. The leading code sits in a position reserved for a country,
  // which is what makes reading it safe here and not in free text.
  ["US-WA-Bellevue", null, "United States"],
  ["IN-KA-Bengaluru", null, "India"],
  // ...and the strings that must not be mistaken for that shape.
  ["Full-Time-Remote", null, null],
  ["Part-Time-Contract", null, null],
  ["Work-From-Home", null, null],
  // Unknown stays unknown; nothing is invented.
  ["Remote", null, null],
  [null, "zz", "zz"],
];

for (const [location, explicit, expected] of COUNTRY_CASES) {
  const got = resolveCountry(location, explicit);
  check(
    `${JSON.stringify(explicit ?? location)} resolves to ${JSON.stringify(expected)}`,
    got === expected,
    `got ${JSON.stringify(got)}`,
  );
}

/**
 * A spread across the alphabet, including the codes this repo has actually
 * seen in feeds. Any of these falling through to its raw value means the
 * ISO table has a hole, and a hole means a split bucket.
 */
const ISO_SPREAD = [
  "ar", "au", "be", "bg", "br", "ca", "ch", "cn", "cr", "cz", "de", "dk",
  "ee", "es", "fi", "fr", "gb", "gr", "hu", "ie", "il", "in", "it", "jp",
  "kz", "lu", "mx", "my", "nl", "no", "pe", "ph", "pl", "pt", "ro", "rs",
  "se", "sg", "si", "sk", "th", "tr", "ua", "us", "vn", "za",
];

const unexpanded = ISO_SPREAD.filter((code) => {
  const got = resolveCountry(null, code);
  return got === null || got === code || got.length <= 2;
});

check(
  `all ${ISO_SPREAD.length} sampled ISO codes expand to a country name`,
  unexpanded.length === 0,
  unexpanded.length ? `still raw: ${unexpanded.join(", ")}` : "",
);

/* -------------------------------------------------------------------------- */

/**
 * Script labelling.
 *
 * The catalog carries listings employers published in other writing systems.
 * The product shows those titles unchanged and labels the script — it never
 * translates, because it holds no translation, and an invented English title
 * would be an invented job title.
 *
 * The case that matters is the CJK one: kana is decisive for Japanese, but
 * Han characters alone are not, so a Han-only title must be labelled by its
 * script rather than asserted to be Chinese.
 */
section("Script labelling");
{
  const SCRIPT_CASES: [string, string | null][] = [
    // A real title from the live catalog.
    ["旗舰店运营店长（京东/天猫） Flagship Store Operations Manager", "Han"],
    ["エンジニア 採用", "Japanese"],
    ["소프트웨어 엔지니어", "Korean"],
    ["Разработчик", "Cyrillic"],
    ["מהנדס תוכנה", "Hebrew"],
    ["सॉफ्टवेयर इंजीनियर", "Devanagari"],
    // Latin script, accents and all, needs no badge — the reader is not
    // helped by being told that "Ingénieur" uses Latin letters.
    ["Ingénieur logiciel", null],
    ["Software Engineer, Platform (Remote)", null],
    ["Kỹ sư phần mềm", null],
    ["", null],
  ];

  for (const [title, expected] of SCRIPT_CASES) {
    const got = detectScript(title);
    check(
      `${JSON.stringify(title.slice(0, 28))} → ${JSON.stringify(expected)}`,
      got === expected,
      `got ${JSON.stringify(got)}`,
    );
  }

  check(
    "a mixed Han/English title is still labelled, not translated",
    scriptLabel("央国企大用户销售代表 Key User Sales Rep") === "Han script",
  );
  check(
    "an English title carries no script badge",
    scriptLabel("Backend Engineer") === null,
  );
}

/* -------------------------------------------------------------------------- */

console.log(
  failures === 0
    ? "\nAll filter checks passed."
    : `\n${failures} filter ${failures === 1 ? "check" : "checks"} failed.`,
);

process.exit(failures === 0 ? 0 : 1);
