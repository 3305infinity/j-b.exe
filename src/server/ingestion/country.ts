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
 * ISO 3166-1 alpha-2, in full.
 *
 * Used for one narrow purpose: a feed that fills its *own* country column
 * with a bare code. There the code is unambiguous — the employer put it in
 * a field labelled "country" — so it can be expanded safely.
 *
 * This exists because a partial list silently corrupts the facet rather
 * than failing. An unrecognised code used to fall through to the raw
 * value, so "hu" became its own bucket beside "Hungary", "gb" sat beside
 * "United Kingdom", and a country filter found a fraction of its listings.
 * Each missing code is one more split country, and there is no error to
 * notice. Completeness is the only state of this table that is correct.
 *
 * It is deliberately NOT consulted when scanning free location text, where
 * a two-letter token is usually a state or an abbreviation, not a country.
 */
const ISO_A2: Record<string, string> = {
  af: "Afghanistan", ax: "Åland Islands", al: "Albania", dz: "Algeria",
  as: "American Samoa", ad: "Andorra", ao: "Angola", ai: "Anguilla",
  aq: "Antarctica", ag: "Antigua and Barbuda", ar: "Argentina",
  am: "Armenia", aw: "Aruba", au: "Australia", at: "Austria",
  az: "Azerbaijan", bs: "Bahamas", bh: "Bahrain", bd: "Bangladesh",
  bb: "Barbados", by: "Belarus", be: "Belgium", bz: "Belize", bj: "Benin",
  bm: "Bermuda", bt: "Bhutan", bo: "Bolivia", bq: "Bonaire",
  ba: "Bosnia and Herzegovina", bw: "Botswana", bv: "Bouvet Island",
  br: "Brazil", io: "British Indian Ocean Territory", bn: "Brunei",
  bg: "Bulgaria", bf: "Burkina Faso", bi: "Burundi", cv: "Cabo Verde",
  kh: "Cambodia", cm: "Cameroon", ca: "Canada", ky: "Cayman Islands",
  cf: "Central African Republic", td: "Chad", cl: "Chile", cn: "China",
  cx: "Christmas Island", cc: "Cocos Islands", co: "Colombia",
  km: "Comoros", cd: "DR Congo", cg: "Congo", ck: "Cook Islands",
  cr: "Costa Rica", ci: "Côte d'Ivoire", hr: "Croatia", cu: "Cuba",
  cw: "Curaçao", cy: "Cyprus", cz: "Czechia", dk: "Denmark",
  dj: "Djibouti", dm: "Dominica", do: "Dominican Republic", ec: "Ecuador",
  eg: "Egypt", sv: "El Salvador", gq: "Equatorial Guinea", er: "Eritrea",
  ee: "Estonia", sz: "Eswatini", et: "Ethiopia", fk: "Falkland Islands",
  fo: "Faroe Islands", fj: "Fiji", fi: "Finland", fr: "France",
  gf: "French Guiana", pf: "French Polynesia",
  tf: "French Southern Territories", ga: "Gabon", gm: "Gambia",
  ge: "Georgia", de: "Germany", gh: "Ghana", gi: "Gibraltar", gr: "Greece",
  gl: "Greenland", gd: "Grenada", gp: "Guadeloupe", gu: "Guam",
  gt: "Guatemala", gg: "Guernsey", gn: "Guinea", gw: "Guinea-Bissau",
  gy: "Guyana", ht: "Haiti", hm: "Heard Island and McDonald Islands",
  va: "Vatican City", hn: "Honduras", hk: "Hong Kong", hu: "Hungary",
  is: "Iceland", in: "India", id: "Indonesia", ir: "Iran", iq: "Iraq",
  ie: "Ireland", im: "Isle of Man", il: "Israel", it: "Italy",
  jm: "Jamaica", jp: "Japan", je: "Jersey", jo: "Jordan",
  kz: "Kazakhstan", ke: "Kenya", ki: "Kiribati", kp: "North Korea",
  kr: "South Korea", kw: "Kuwait", kg: "Kyrgyzstan", la: "Laos",
  lv: "Latvia", lb: "Lebanon", ls: "Lesotho", lr: "Liberia", ly: "Libya",
  li: "Liechtenstein", lt: "Lithuania", lu: "Luxembourg", mo: "Macao",
  mg: "Madagascar", mw: "Malawi", my: "Malaysia", mv: "Maldives",
  ml: "Mali", mt: "Malta", mh: "Marshall Islands", mq: "Martinique",
  mr: "Mauritania", mu: "Mauritius", yt: "Mayotte", mx: "Mexico",
  fm: "Micronesia", md: "Moldova", mc: "Monaco", mn: "Mongolia",
  me: "Montenegro", ms: "Montserrat", ma: "Morocco", mz: "Mozambique",
  mm: "Myanmar", na: "Namibia", nr: "Nauru", np: "Nepal",
  nl: "Netherlands", nc: "New Caledonia", nz: "New Zealand",
  ni: "Nicaragua", ne: "Niger", ng: "Nigeria", nu: "Niue",
  nf: "Norfolk Island", mk: "North Macedonia",
  mp: "Northern Mariana Islands", no: "Norway", om: "Oman",
  pk: "Pakistan", pw: "Palau", ps: "Palestine", pa: "Panama",
  pg: "Papua New Guinea", py: "Paraguay", pe: "Peru", ph: "Philippines",
  pn: "Pitcairn", pl: "Poland", pt: "Portugal", pr: "Puerto Rico",
  qa: "Qatar", re: "Réunion", ro: "Romania", ru: "Russia", rw: "Rwanda",
  bl: "Saint Barthélemy", sh: "Saint Helena", kn: "Saint Kitts and Nevis",
  lc: "Saint Lucia", mf: "Saint Martin",
  pm: "Saint Pierre and Miquelon",
  vc: "Saint Vincent and the Grenadines", ws: "Samoa", sm: "San Marino",
  st: "Sao Tome and Principe", sa: "Saudi Arabia", sn: "Senegal",
  rs: "Serbia", sc: "Seychelles", sl: "Sierra Leone", sg: "Singapore",
  sx: "Sint Maarten", sk: "Slovakia", si: "Slovenia",
  sb: "Solomon Islands", so: "Somalia", za: "South Africa",
  gs: "South Georgia and the South Sandwich Islands", ss: "South Sudan",
  es: "Spain", lk: "Sri Lanka", sd: "Sudan", sr: "Suriname",
  sj: "Svalbard and Jan Mayen", se: "Sweden", ch: "Switzerland",
  sy: "Syria", tw: "Taiwan", tj: "Tajikistan", tz: "Tanzania",
  th: "Thailand", tl: "Timor-Leste", tg: "Togo", tk: "Tokelau",
  to: "Tonga", tt: "Trinidad and Tobago", tn: "Tunisia", tr: "Turkey",
  tm: "Turkmenistan", tc: "Turks and Caicos Islands", tv: "Tuvalu",
  ug: "Uganda", ua: "Ukraine", ae: "United Arab Emirates",
  gb: "United Kingdom", us: "United States",
  um: "United States Minor Outlying Islands", uy: "Uruguay",
  uz: "Uzbekistan", vu: "Vanuatu", ve: "Venezuela", vn: "Vietnam",
  vg: "British Virgin Islands", vi: "United States Virgin Islands",
  wf: "Wallis and Futuna", eh: "Western Sahara", ye: "Yemen",
  zm: "Zambia", zw: "Zimbabwe",
};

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
 * US state codes, which collide with country codes far more than is
 * comfortable: CA, IN, DE, ID, IL, CO, MA, AR, LA, MD, MT, NE, PA and
 * more are each both a state and a country.
 *
 * The collision is not theoretical. Before this set existed, every
 * "San Francisco, CA" in the catalogue was filed under Canada — 241 of
 * them — "Chicago, IL" was Israel, and "Denver, CO" was Colombia. A feed
 * of US listings written "City, ST" is the single most common location
 * format there is, so the country pass could not be allowed to read the
 * trailing token as a country and stop.
 */
const US_STATE_CODES = new Set([
  "al", "ak", "az", "ar", "ca", "co", "ct", "de", "fl", "ga", "hi", "ia",
  "id", "il", "in", "ks", "ky", "la", "ma", "md", "me", "mi", "mn", "mo",
  "ms", "mt", "nc", "nd", "ne", "nh", "nj", "nm", "nv", "ny", "oh", "ok",
  "or", "pa", "ri", "sc", "sd", "tn", "tx", "ut", "va", "vt", "wa", "wi",
  "wv", "wy", "dc",
]);

/** A token that could equally be a country code or a US state code. */
function isAmbiguousCode(segment: string): boolean {
  return segment.length === 2 && US_STATE_CODES.has(segment);
}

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
    const statedText = normalise(stated);
    const canonical = matchCountryName(statedText);
    if (canonical) return canonical;
    // A bare two-letter code in a field the feed itself labelled "country"
    // is unambiguous, unlike the same two letters loose in location text —
    // so here, and only here, the full ISO table applies.
    if (/^[a-z]{2}$/.test(statedText)) {
      const iso = ISO_A2[statedText];
      if (iso) return iso;
    }
    return stated;
  }

  if (!location) return null;
  const text = normalise(location);
  if (!text) return null;

  // "Remote", "Worldwide" and similar name no country at all.
  if (/^(remote|anywhere|worldwide|global|multiple locations)$/.test(text)) {
    return null;
  }

  /**
   * The structured "US-WA-Bellevue" shape some ATS boards publish.
   *
   * ISO 3166-2 in all but name: country code, subdivision code, city. The
   * leading two letters sit in a position reserved for a country, which
   * makes them as unambiguous as a feed's own country field — unlike the
   * same two letters loose in free text, where "li" is a city fragment far
   * more often than it is Liechtenstein.
   *
   * The shape has to match in full before the code is read. Requiring a
   * short subdivision segment and a third segment after it is what keeps
   * "Full-Time-Remote" and "Part-Time-Contract" out: neither opens with
   * exactly two letters followed by a hyphen.
   */
  const structured = /^([a-z]{2})-([a-z0-9]{1,3})-(.+)$/.exec(text);
  if (structured) {
    const iso = ISO_A2[structured[1]];
    if (iso) return iso;
  }

  const segments = text.split(/[,/|•·–—]+/).map((s) => s.trim()).filter(Boolean);
  // The same split on the untouched string, so the original casing of each
  // segment is still available further down.
  const rawSegments = location
    .split(/[,/|•·–—]+/)
    .map((s) => s.replace(/[().]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  /*
   * A country name anywhere in the string, last segment first — feeds write
   * "City, Region, Country" far more often than the reverse.
   *
   * A match on a two-letter token that is also a US state code is held
   * back rather than returned. "San Francisco, CA" and "Vancouver, BC, ca"
   * are both real, and the trailing token alone cannot tell them apart, so
   * the city table below is given the first word on it.
   */
  let ambiguous: { country: string; index: number } | null = null;

  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]!;
    const hit = matchCountryName(segment);
    if (!hit) continue;
    if (isAmbiguousCode(segment)) {
      ambiguous ??= { country: hit, index: i };
      continue;
    }
    return hit;
  }

  // Then an unambiguous city, which settles most of the collisions above:
  // "San Francisco, CA" is California because San Francisco is a US city,
  // and "bengaluru, in" is India for exactly the same reason.
  for (const segment of segments) {
    for (const [city, country] of CITY_COUNTRY) {
      if (segment === city || segment.startsWith(`${city} `)) return country;
    }
  }

  if (ambiguous) {
    /*
     * No known city, so the shape of the string decides.
     *
     * "City, ST" in exactly two segments is the US postal convention, and
     * a country code does not appear there — written out, a non-US address
     * puts the country third, after a region ("Vancouver, BC, ca"). Case
     * is the tiebreak within that: these feeds write US state codes
     * uppercase and country codes lowercase, consistently enough across
     * every source in the catalogue to separate "Foster City, CA" from
     * "telengana, in", and the city table overrides it either way.
     */
    const raw = rawSegments[ambiguous.index];
    const upper = raw !== undefined && raw === raw.toUpperCase();
    if (segments.length === 2 && upper) return "United States";
    return ambiguous.country;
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
