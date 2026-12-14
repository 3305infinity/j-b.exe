import "dotenv/config";

import { getConnector } from "@/server/ingestion/registry";
import { createHttpClient } from "@/server/ingestion/http";
import { createStore } from "@/server/ingestion/store";

/**
 * Bulk board discovery.
 *
 * ## Why this exists
 *
 * The catalog's bottleneck was never the number of connectors. An audit of
 * the live database found eleven boards in total across seven sources —
 * four Greenhouse, three Ashby, one Lever. Greenhouse alone averages ~123
 * listings per board, so the gap between "six connectors" and "a real job
 * board" is almost entirely a gap in *boards*, not adapters. Two hundred
 * Greenhouse boards is worth more than any ten new connectors.
 *
 * So this probes candidate company slugs against every implemented ATS
 * connector and registers the ones that answer with real postings.
 *
 * ## How a candidate becomes a board
 *
 * Nothing is invented. A slug is only registered after the connector's own
 * `probeBoard` returns `ok` *and* a non-zero count — meaning that exact
 * board exists and currently has listings. A slug that 404s, or exists but
 * is empty, is discarded rather than registered hopefully.
 *
 * Already-registered boards are skipped, so this is safe to re-run and
 * cheap to extend: add names to the candidate list and run it again.
 *
 *   npm run discover:boards                 # the built-in candidate list
 *   npm run discover:boards -- --file x.txt # one "source slug" pair per line
 *   npm run discover:boards -- --dry-run    # probe and report, register nothing
 */

/**
 * ATS connectors worth probing a company slug against.
 *
 * SmartRecruiters was implemented but never probed here, so the only boards
 * it ever had were ones added by hand.
 */
const ATS = [
  "greenhouse",
  "lever",
  "ashby",
  "workable",
  "recruitee",
  "smartrecruiters",
] as const;

/**
 * Candidate company slugs.
 *
 * Hand-curated rather than scraped: these are companies known to hire
 * publicly, weighted towards India and towards employers that take
 * interns and new graduates, which is who this product is for. Most will
 * not resolve on most platforms — that is expected and costs one HEAD-like
 * request each.
 */
const CANDIDATES = [
  // Indian product companies and startups
  "razorpay", "zerodha", "cred", "groww", "meesho", "swiggy", "zomato",
  "phonepe", "paytm", "flipkart", "myntra", "nykaa", "lenskart", "urbancompany",
  "dream11", "sharechat", "unacademy", "byjus", "vedantu", "upgrad", "physicswallah",
  "zetaservices", "zeta", "browserstack", "postman", "freshworks", "chargebee",
  "clevertap", "darwinbox", "innovaccer", "hasura", "whatfix", "mindtickle",
  "sprinklr", "icertis", "druva", "netradyne", "uniphore", "gupshup",
  "slice", "jupiter", "navi", "acko", "policybazaar", "cardekho", "cars24",
  "udaan", "zepto", "blinkit", "dunzo", "rapido", "ola", "oyorooms", "oyo",
  "delhivery", "shiprocket", "zoho", "wingify", "nutanix", "juspay",
  "setu", "m2p", "signzy", "khatabook", "classplus", "leadsquared",
  "apnaco", "scaler", "newtonschool", "springworks", "plivo", "exotel",
  "atlan", "fampay", "jar", "cult", "healthifyme", "practo", "pristyncare",
  "turtlemint", "ditto", "smallcase", "tickertape", "wint", "stable",

  /*
   * A second, larger India pass.
   *
   * The live catalog resolved only 711 listings to India against 5,041
   * elsewhere, and the cause is structural rather than a bug: every ATS
   * connector is company-by-company, so India coverage is exactly as wide
   * as this list is. The India-only job boards — Naukri, Internshala,
   * Foundit, Instahyre, Cutshort, Hirist, Apna, Wellfound — all forbid
   * automated collection in their terms, and that route stays closed. The
   * legitimate path to Indian listings is Indian employers' own career
   * pages, which is this.
   *
   * Every one still has to answer `probeBoard` with real postings before
   * it is registered, so a wrong guess here costs one request and adds
   * nothing to the catalog.
   */

  // IT services and global capability centres, India's largest employers
  // of new graduates by a wide margin.
  "infosys", "wipro", "tcs", "hcltech", "techmahindra", "ltimindtree",
  "mphasis", "persistent", "zensar", "cyient", "happiestminds", "coforge",
  "birlasoft", "sonata", "hexaware", "newgen", "intellect", "nucleus",
  "quesscorp", "firstsource", "wns", "genpact", "ugamsolutions",
  "thoughtworks", "publicissapient", "globallogic", "epam", "nagarro",
  "xoriant", "gslab", "clarivate", "tigeranalytics", "fractal",
  "mathco", "quantiphi", "latentview", "affine", "coriolis",

  // Indian banks, insurers and financial services
  "hdfcbank", "icicibank", "axisbank", "kotak", "yesbank", "idfcfirstbank",
  "bajajfinserv", "bajajfinance", "pinelabs", "razorpayx", "cashfree",
  "payu", "billdesk", "mswipe", "instamojo", "lendingkart", "capitalfloat",
  "indifi", "kreditbee", "moneyview", "fibe", "zestmoney", "aditi",
  "angelone", "upstox", "fyers", "dhan", "indmoney", "scripbox",
  "wealthy", "kuvera", "piggy", "stockgro", "rupeek", "finbox",

  // Consumer internet, commerce and logistics
  "bigbasket", "licious", "countrydelight", "wakefit", "boat", "noise",
  "mamaearth", "sugarcosmetics", "purplle", "bombayshavingcompany",
  "thesouledstore", "bewakoof", "snitch", "zivame", "firstcry",
  "pepperfry", "urbanic", "ajio", "tatacliq", "tataneu", "jiomart",
  "ecomexpress", "xpressbees", "lastmile", "porter", "blackbuck",
  "locus", "fareye", "shadowfax", "zomatohyperpure", "swiggyinstamart",

  // Health, education and SaaS
  "cure", "tataonemg", "netmeds", "apollo247", "medibuddy", "phable",
  "whitehatjr", "cuemath", "emeritus", "greatlearning", "simplilearn",
  "testbook", "adda247", "doubtnut", "toppr", "embibe", "lido",
  "sprinto", "zluri", "rocketlane", "facilio", "zenduty", "hyperverge",
  "fyle", "chargezen", "nected", "appsmith", "devtron", "flyfin",
  "spotdraft", "clarisights", "toplyne", "nanonets", "mindtickleindia",
  "skitai", "observe", "airbase", "chargebeeindia", "zarget",

  // Deep tech, space, energy and manufacturing — a large and often missed
  // slice of Indian engineering hiring.
  "agnikul", "skyroot", "pixxel", "digantara", "dhruvaspace", "bellatrix",
  "etherealx", "tonbo", "ideaforge", "garuda", "newspace", "zetwerk",
  "ather", "ola-electric", "olaelectric", "euler", "altigreen", "bounce",
  "log9", "exponent", "battrixx", "statiq", "charge-zone", "magenta",
  "stellapps", "ninjacart", "deheat", "waycool", "absolute", "arya",

  // Global technology, all of which hire in India
  "stripe", "databricks", "figma", "notion", "dropbox", "gitlab", "zapier",
  "coinbase", "doordash", "twilio", "asana", "grammarly", "airbnb", "discord",
  "anthropic", "openai", "scaleai", "cloudflare", "mongodb", "elastic",
  "confluent", "snyk", "hashicorp", "datadog", "snowflake", "atlassian",
  "canva", "miro", "intercom", "segment", "amplitude", "mixpanel",
  "duolingo", "robinhood", "instacart", "reddit", "pinterest", "squarespace",
  "shopify", "spotify", "razorpaysoftware", "plaid", "brex", "rippling",
  "deel", "remote", "gusto", "carta", "mercury", "linear", "vanta",
  "supabase", "posthog", "replit", "vercel", "netlify", "render",
  "clerk", "ramp", "retool", "airtable", "webflow", "loom", "calendly",
  "lattice", "gong", "outreach", "klaviyo", "attentive", "braze",
  "sentry", "launchdarkly", "circleci", "sourcegraph", "temporal",
  "cockroachlabs", "timescale", "neondatabase", "planetscale", "fly",
  "huggingface", "weightsandbiases", "pinecone", "weaviate", "langchain",
  "modal", "together", "perplexityai", "cohere", "runwayml", "elevenlabs",
];

interface Hit {
  sourceId: string;
  slug: string;
  jobCount: number;
}

function parseArgs() {
  const argv = process.argv.slice(2);
  const fileIndex = argv.indexOf("--file");
  return {
    dryRun: argv.includes("--dry-run"),
    /** Pull candidates from Wikidata instead of the hand-typed list. */
    wikidata: argv.includes("--wikidata"),
    file: fileIndex === -1 ? null : argv[fileIndex + 1],
    only: (() => {
      const i = argv.indexOf("--source");
      return i === -1 ? null : argv[i + 1];
    })(),
  };
}

async function main() {
  const args = parseArgs();
  const store = await createStore();

  if ("seedRegistry" in store && typeof store.seedRegistry === "function") {
    await (store as { seedRegistry(): Promise<void> }).seedRegistry();
  }

  const sources = args.only ? [args.only] : [...ATS];

  /** Pairs already in the database, so a re-run costs nothing for them. */
  const existing = new Set<string>();
  for (const sourceId of sources) {
    for (const board of await store.listBoards(sourceId)) {
      existing.add(`${sourceId}:${board.boardIdentifier}`);
    }
  }

  let candidates = CANDIDATES.map((slug) => ({ slug, sources }));

  if (args.wikidata) {
    /*
     * Automated candidates, so coverage stops being a function of what
     * somebody remembered to type. Wikidata is queried for Indian
     * companies in industries that plausibly use a hosted ATS, and the
     * slug is derived from each one's own domain — see
     * `server/ingestion/discovery/wikidata`.
     *
     * Merged with the curated list rather than replacing it: the two
     * overlap, and the curated entries are the higher-yield half.
     */
    const { wikidataCandidates } = await import(
      "@/server/ingestion/discovery/wikidata"
    );

    const found = await wikidataCandidates();
    console.log(`\nWikidata returned ${found.length} usable candidate slug(s).`);

    const merged = new Set([...CANDIDATES, ...found.map((c) => c.slug)]);
    candidates = [...merged].map((slug) => ({ slug, sources }));
  }

  if (args.file) {
    const { readFileSync } = await import("node:fs");
    const lines = readFileSync(args.file, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));

    candidates = lines.map((line) => {
      const [a, b] = line.split(/\s+/);
      return b ? { slug: b, sources: [a] } : { slug: a, sources };
    });
  }

  console.log(
    `\nProbing ${candidates.length} candidate(s) against ${sources.join(", ")}.`,
  );
  console.log(`${existing.size} board(s) already registered; those are skipped.\n`);

  const http = createHttpClient({ minIntervalMs: 250 });

  const hits: Hit[] = [];
  let probed = 0;

  for (const candidate of candidates) {
    for (const sourceId of candidate.sources) {
      if (existing.has(`${sourceId}:${candidate.slug}`)) continue;

      const connector = getConnector(sourceId);
      if (!connector?.probeBoard) continue;
      if (!connector.validateBoard(candidate.slug).ok) continue;

      probed++;
      try {
        const result = await connector.probeBoard(candidate.slug, http);

        // Registered only when the board exists AND has listings. An empty
        // board is a board that contributes nothing and would show as
        // EMPTY on every future sync.
        if (result.ok && (result.jobCount ?? 0) > 0) {
          hits.push({
            sourceId,
            slug: candidate.slug,
            jobCount: result.jobCount ?? 0,
          });
          console.log(
            `  found  ${sourceId.padEnd(16)} ${candidate.slug.padEnd(22)} ${result.jobCount} jobs`,
          );
        }
      } catch {
        // A 404 is the expected answer for most pairs. Not worth logging.
      }
    }
  }

  console.log(
    `\n${probed} probe(s), ${hits.length} real board(s) found, ` +
      `${hits.reduce((n, h) => n + h.jobCount, 0)} listings behind them.`,
  );

  if (args.dryRun) {
    console.log("\n--dry-run: nothing registered.\n");
    return;
  }

  for (const hit of hits) {
    await store.addBoard({
      sourceId: hit.sourceId,
      boardIdentifier: hit.slug,
      enabled: true,
    });
  }

  console.log(`\n${hits.length} board(s) registered. Run the worker to sync them.\n`);

  const bySource = new Map<string, number>();
  for (const hit of hits) {
    bySource.set(hit.sourceId, (bySource.get(hit.sourceId) ?? 0) + 1);
  }
  for (const [sourceId, count] of bySource) {
    console.log(`  ${sourceId.padEnd(16)} +${count} board(s)`);
  }
  console.log();
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Board discovery failed:", error);
    process.exit(1);
  });
