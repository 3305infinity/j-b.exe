import "server-only";

import { safeFetch } from "@/server/net/safe-fetch";

/**
 * Candidate company slugs from Wikidata.
 *
 * ## Why Wikidata
 *
 * The bottleneck on coverage is boards, not connectors — an ATS connector
 * only sees the companies whose board identifiers we know. Until now that
 * list was hand-typed, so coverage was exactly as wide as somebody's
 * memory of Indian employers.
 *
 * Wikidata is the one company directory that is unambiguously free to
 * query programmatically: the data is CC0, the SPARQL endpoint exists for
 * this purpose, and the only condition is a descriptive User-Agent, which
 * this sends. No key, no trial, no terms to interpret.
 *
 * ## Why the domain, not the name
 *
 * An ATS board identifier is almost always the company's domain without
 * its suffix — `razorpay.com` is `razorpay` on Greenhouse. Deriving the
 * slug from `P856` (official website) rather than from the English label
 * avoids the whole class of failures where "Tata Consultancy Services"
 * becomes `tata-consultancy-services` and matches nothing.
 *
 * ## What this does not do
 *
 * It does not register anything. It returns candidates; every one still
 * has to answer the connector's own `probeBoard` with real listings
 * before it becomes a board. A wrong guess here costs one request.
 *
 * ## Honest scale
 *
 * Wikidata's coverage of Indian companies is thinner than its coverage of
 * American ones — a few hundred in the industries that use these ATS
 * platforms, not thousands. This widens the candidate pool; it does not
 * replace the curated list, and the two overlap.
 */

const ENDPOINT = "https://query.wikidata.org/sparql";

/** India. */
const COUNTRY_INDIA = "wd:Q668";

/**
 * Industries whose companies plausibly use a hosted ATS.
 *
 * Deliberately not "every company in India": a sweet shop with a
 * Wikidata entry is a wasted probe against six platforms. These are the
 * sectors that hire software and graduate talent through a job board.
 */
const INDUSTRIES = [
  "Q638608", // software industry
  "Q11661", // information technology
  "Q880371", // internet
  "Q837171", // financial technology
  "Q1472052", // e-commerce
  "Q188572", // telecommunications
  "Q334384", // consulting
  "Q3914", // education
  "Q31207", // pharmaceutical industry
  "Q864377", // biotechnology
];

export interface WikidataCompany {
  name: string;
  website: string;
  /** The board identifier this company would most likely use. */
  slug: string;
}

/**
 * `https://www.razorpay.com/careers` -> `razorpay`.
 *
 * Returns null when nothing usable survives: an IP address, a bare TLD, a
 * slug too short to be a real board, or a host under a platform we would
 * only be probing for the platform itself.
 */
export function slugFromWebsite(website: string): string | null {
  let host: string;
  try {
    host = new URL(website).hostname.toLowerCase();
  } catch {
    return null;
  }

  // Not a name — nothing to derive.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;

  const parts = host.replace(/^www\./, "").split(".");
  if (parts.length < 2) return null;

  /*
   * Take the label before the public suffix. `.co.in`, `.com.au` and
   * friends are two labels, so a second-level suffix is stepped over —
   * otherwise `infosys.co.in` would yield "co".
   */
  const SECOND_LEVEL = new Set(["co", "com", "net", "org", "ac", "gov", "edu"]);
  let index = parts.length - 2;
  if (index > 0 && SECOND_LEVEL.has(parts[index])) index -= 1;

  const label = parts[index];

  // A hosted page is the host's board, not this company's.
  const HOSTS = new Set([
    "github",
    "wordpress",
    "blogspot",
    "wixsite",
    "weebly",
    "google",
    "facebook",
    "linkedin",
  ]);
  if (HOSTS.has(label)) return null;

  const slug = label.replace(/[^a-z0-9-]/g, "");

  // Two characters is not a board identifier; it is a typo.
  return slug.length >= 3 ? slug : null;
}

/** The SPARQL text. Kept separate so it can be read and checked by eye. */
function query(limit: number): string {
  return `SELECT DISTINCT ?companyLabel ?website WHERE {
  ?company wdt:P17 ${COUNTRY_INDIA} ;
           wdt:P452 ?industry ;
           wdt:P856 ?website .
  VALUES ?industry { ${INDUSTRIES.map((id) => `wd:${id}`).join(" ")} }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
}
LIMIT ${limit}`;
}

interface SparqlResponse {
  results: {
    bindings: {
      companyLabel?: { value: string };
      website?: { value: string };
    }[];
  };
}

/**
 * Candidate slugs for Indian companies, de-duplicated.
 *
 * Fetched through `safeFetch` like every other outbound request whose URL
 * is not hardcoded end to end — the endpoint is fixed here, but the
 * habit is cheap and the body is capped either way.
 */
export async function wikidataCandidates(
  limit = 1500,
): Promise<WikidataCompany[]> {
  const url = `${ENDPOINT}?format=json&query=${encodeURIComponent(query(limit))}`;

  const response = await safeFetch(url, {
    // The endpoint is a shared public service and the query is a join
    // across ten industries; it is not always quick.
    timeoutMs: 60_000,
    maxBytes: 8 * 1024 * 1024,
    headers: {
      accept: "application/sparql-results+json",
      // Wikidata's access policy asks for a descriptive agent with a
      // contact route. It carries no user or project detail.
      "user-agent":
        "JBFinderJobAggregator/0.1 (+https://github.com/3305infinity/j-b.exe)",
    },
  });

  if (response.status !== 200) {
    throw new Error(`Wikidata returned HTTP ${response.status}`);
  }

  const parsed = JSON.parse(response.body) as SparqlResponse;

  const bySlug = new Map<string, WikidataCompany>();

  for (const row of parsed.results.bindings) {
    const website = row.website?.value;
    const name = row.companyLabel?.value;
    if (!website || !name) continue;

    // An unlabelled entity comes back as its Q-number; it tells us nothing.
    if (/^Q\d+$/.test(name)) continue;

    const slug = slugFromWebsite(website);
    if (!slug || bySlug.has(slug)) continue;

    bySlug.set(slug, { name, website, slug });
  }

  return [...bySlug.values()];
}
