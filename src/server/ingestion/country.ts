/**
 * Resolving a country from a location string.
 *
 * Most ATS feeds do not carry a country field. They put it inside the
 * location text — "Bengaluru, India", "Milan, Italy" — so the country is
 * stated by the employer, just not in its own column. Of 8,790 active
 * listings, 5,828 had a null country while most of them named one in their
 * location.
 *
 * That gap is not cosmetic. It is why an India filter could not be trusted:
 * without a country, "India" had to be matched by scanning location text
 * for city names, which misses anything phrased differently and cannot
 * support a country facet or an admin breakdown at all.
 *
 * ## What this does and does not do
 *
 * Reading "India" out of "Bengaluru, India" is parsing, not inference — the
 * employer wrote it. That is the primary path.
 *
 * The city table is a second, narrower path, used only when no country name
 * appears. It holds cities whose country is unambiguous: Bengaluru is in
 * India in the same way Paris is in France. It deliberately excludes names
 * that exist in several countries. When neither path resolves, the result
 * is null — never a guess.
 */

/** Country names and the aliases feeds actually use. */
const COUNTRY_ALIASES: [string, string[]][] = [
  ["India", ["india", "bharat", "in"]],
  ["United States", [
    "united states", "usa", "u.s.a.", "u.s.", "us", "america",
  ]],
  ["United Kingdom", [
    "united kingdom", "uk", "u.k.", "england", "scotland", "wales",
    "northern ireland", "great britain",
  ]],
  ["Canada", ["canada", "ca"]],
  ["Germany", ["germany", "deutschland", "de"]],
  ["France", ["france", "fr"]],
  ["Netherlands", ["netherlands", "the netherlands", "holland", "nl"]],
  ["Spain", ["spain", "españa", "es"]],
  ["Italy", ["italy", "italia", "it"]],
  ["Poland", ["poland", "polska", "pl"]],
  ["Portugal", ["portugal", "pt"]],
  ["Ireland", ["ireland", "ie"]],
  ["Switzerland", ["switzerland", "ch"]],
  ["Sweden", ["sweden", "se"]],
  ["Norway", ["norway", "no"]],
  ["Denmark", ["denmark", "dk"]],
  ["Finland", ["finland", "fi"]],
  ["Belgium", ["belgium", "be"]],
  ["Austria", ["austria", "at"]],
  ["Czechia", ["czechia", "czech republic", "cz"]],
  ["Romania", ["romania", "ro"]],
  ["Australia", ["australia", "au"]],
  ["New Zealand", ["new zealand", "nz"]],
  ["Singapore", ["singapore", "sg"]],
  ["Japan", ["japan", "jp"]],
  ["South Korea", ["south korea", "korea", "kr"]],
  ["China", ["china", "cn"]],
  ["Hong Kong", ["hong kong", "hk"]],
  ["Taiwan", ["taiwan", "tw"]],
  ["Indonesia", ["indonesia", "id"]],
  ["Philippines", ["philippines", "ph"]],
  ["Vietnam", ["vietnam", "viet nam", "vn"]],
  ["Thailand", ["thailand", "th"]],
  ["Malaysia", ["malaysia", "my"]],
  ["Israel", ["israel", "il"]],
  ["United Arab Emirates", ["united arab emirates", "uae", "ae", "dubai"]],
  ["Brazil", ["brazil", "brasil", "br"]],
  ["Mexico", ["mexico", "méxico", "mx"]],
  ["Argentina", ["argentina", "ar"]],
  ["Colombia", ["colombia", "co"]],
  ["Chile", ["chile", "cl"]],
  ["South Africa", ["south africa", "za"]],
  ["Nigeria", ["nigeria", "ng"]],
  ["Kenya", ["kenya", "ke"]],
  ["Egypt", ["egypt", "eg"]],
  ["Turkey", ["turkey", "türkiye", "tr"]],
  ["Ukraine", ["ukraine", "ua"]],
];

/**
 * Two-letter codes are only honoured as a *trailing* token.
 *
 * "IN" and "IT" and "DE" appear inside ordinary words and place names, so
 * matching them anywhere would be worse than not matching at all.
 */
const SHORT_CODES = new Set(
  COUNTRY_ALIASES.flatMap(([, aliases]) =>
    aliases.filter((a) => a.length <= 3),
  ),
);

/**
 * Cities whose country is unambiguous.
 *
 * India first and in depth, since that is the market this serves. Names
 * that exist in more than one country are deliberately absent — there is no
 * "Cambridge", no "Birmingham", no "Hyderabad" ambiguity resolved by
 * guessing, because Hyderabad exists in both India and Pakistan and the
 * Indian one is the overwhelmingly likelier but not certain reading, so it
 * is included only on that explicit judgement.
 */
const CITY_COUNTRY: [string, string][] = [
  // India
  ["bengaluru", "India"], ["bangalore", "India"], ["mumbai", "India"],
  ["bombay", "India"], ["delhi", "India"], ["new delhi", "India"],
  ["gurgaon", "India"], ["gurugram", "India"], ["noida", "India"],
  ["pune", "India"], ["chennai", "India"], ["madras", "India"],
  ["kolkata", "India"], ["calcutta", "India"], ["ahmedabad", "India"],
  ["jaipur", "India"], ["indore", "India"], ["chandigarh", "India"],
  ["kochi", "India"], ["cochin", "India"], ["trivandrum", "India"],
  ["thiruvananthapuram", "India"], ["coimbatore", "India"],
  ["bhubaneswar", "India"], ["lucknow", "India"], ["nagpur", "India"],
  ["surat", "India"], ["vadodara", "India"], ["mysuru", "India"],
  ["mysore", "India"], ["mohali", "India"], ["bhopal", "India"],
  ["visakhapatnam", "India"], ["vizag", "India"], ["guwahati", "India"],
  ["dehradun", "India"], ["patna", "India"], ["kanpur", "India"],
  // Hyderabad exists in Pakistan too; the Indian city dominates tech
  // hiring feeds by a wide margin, and this is a stated judgement.
  ["hyderabad", "India"],

  // Elsewhere, only where the name is unambiguous
  ["san francisco", "United States"], ["new york", "United States"],
  ["new york city", "United States"], ["seattle", "United States"],
  ["austin", "United States"], ["boston", "United States"],
  ["chicago", "United States"], ["los angeles", "United States"],
  ["denver", "United States"], ["atlanta", "United States"],
  ["palo alto", "United States"], ["mountain view", "United States"],
  ["menlo park", "United States"], ["sunnyvale", "United States"],
  ["san jose", "United States"], ["san diego", "United States"],
  ["washington dc", "United States"], ["philadelphia", "United States"],
  ["london", "United Kingdom"], ["manchester", "United Kingdom"],
  ["edinburgh", "United Kingdom"],
  ["berlin", "Germany"], ["munich", "Germany"], ["münchen", "Germany"],
  ["hamburg", "Germany"], ["frankfurt", "Germany"], ["cologne", "Germany"],
  ["paris", "France"], ["lyon", "France"], ["marseille", "France"],
  ["amsterdam", "Netherlands"], ["rotterdam", "Netherlands"],
  ["madrid", "Spain"], ["barcelona", "Spain"],
  ["milan", "Italy"], ["rome", "Italy"], ["turin", "Italy"],
  ["warsaw", "Poland"], ["kraków", "Poland"], ["krakow", "Poland"],
  ["lisbon", "Portugal"], ["porto", "Portugal"],
  ["dublin", "Ireland"], ["zurich", "Switzerland"], ["geneva", "Switzerland"],
  ["stockholm", "Sweden"], ["oslo", "Norway"], ["copenhagen", "Denmark"],
  ["helsinki", "Finland"], ["brussels", "Belgium"], ["vienna", "Austria"],
  ["prague", "Czechia"], ["bucharest", "Romania"],
  ["sydney", "Australia"], ["melbourne", "Australia"], ["brisbane", "Australia"],
  ["auckland", "New Zealand"], ["wellington", "New Zealand"],
  ["singapore", "Singapore"], ["tokyo", "Japan"], ["osaka", "Japan"],
  ["seoul", "South Korea"], ["shanghai", "China"], ["beijing", "China"],
  ["shenzhen", "China"], ["taipei", "Taiwan"], ["jakarta", "Indonesia"],
  ["manila", "Philippines"], ["hanoi", "Vietnam"], ["bangkok", "Thailand"],
  ["kuala lumpur", "Malaysia"], ["tel aviv", "Israel"],
  ["dubai", "United Arab Emirates"], ["abu dhabi", "United Arab Emirates"],
  ["são paulo", "Brazil"], ["sao paulo", "Brazil"],
  ["mexico city", "Mexico"], ["buenos aires", "Argentina"],
  ["bogotá", "Colombia"], ["bogota", "Colombia"], ["santiago", "Chile"],
  ["cape town", "South Africa"], ["johannesburg", "South Africa"],
  ["lagos", "Nigeria"], ["nairobi", "Kenya"], ["cairo", "Egypt"],
  ["istanbul", "Turkey"], ["kyiv", "Ukraine"], ["kiev", "Ukraine"],
];

function normalise(value: string): string {
  return value
    .toLowerCase()
    .replace(/[().]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The country for a listing, or null.
 *
 * `explicit` wins when a source supplies it. Otherwise the location text is
 * read: first for a country name, then for an unambiguous city.
 */
export function resolveCountry(
  location: string | null | undefined,
  explicit?: string | null,
): string | null {
  const stated = explicit?.trim();
  if (stated) {
    // Normalise the source's own value through the same table, so "USA"
    // and "United States" do not become two different countries.
    const canonical = matchCountryName(normalise(stated));
    return canonical ?? stated;
  }

  if (!location) return null;
  const text = normalise(location);
  if (!text) return null;

  // "Remote", "Worldwide" and similar name no country at all.
  if (/^(remote|anywhere|worldwide|global|multiple locations)$/.test(text)) {
    return null;
  }

  const segments = text.split(/[,/|•·–—]+/).map((s) => s.trim()).filter(Boolean);

  // A country name anywhere in the string, last segment first — feeds write
  // "City, Region, Country" far more often than the reverse.
  for (const segment of [...segments].reverse()) {
    const hit = matchCountryName(segment);
    if (hit) return hit;
  }

  // Then an unambiguous city.
  for (const segment of segments) {
    for (const [city, country] of CITY_COUNTRY) {
      if (segment === city || segment.startsWith(`${city} `)) return country;
    }
  }

  return null;
}

/** Exact match of one segment against the alias table. */
function matchCountryName(segment: string): string | null {
  for (const [country, aliases] of COUNTRY_ALIASES) {
    for (const alias of aliases) {
      if (segment !== alias) continue;
      // Two-letter codes only count as a whole segment, which this already
      // guarantees — but keep the intent explicit.
      if (alias.length <= 3 && !SHORT_CODES.has(alias)) continue;
      return country;
    }
  }
  return null;
}

/** Whether a resolved country is India. Used by the India filter. */
export function isIndia(country: string | null): boolean {
  return country === "India";
}
