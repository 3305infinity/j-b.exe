/**
 * Does a candidate GitHub list add anything we do not already have?
 *
 *     npm run github-candidates
 *
 * Phase 1 of the feed-expansion brief asks for seven repositories to be
 * assessed rather than implemented, on evidence rather than reputation.
 * This is the evidence: it reads each candidate's published JSON, checks
 * it against the schema the parser expects, and measures the only two
 * numbers that decide the question — how much of it we already hold, and
 * how much of the remainder is relevant to a reader in India.
 *
 * Nothing here writes to the database and nothing here is a connector. It
 * reads public files over the ordinary ingestion HTTP client and prints a
 * table.
 *
 * ## Why overlap is measured on the application URL
 *
 * These lists are not independent catalogues. Several are forks of the
 * same upstream, and all of them point at the employer's own posting, so
 * a listing carried by three repositories is one job. Counting records
 * would therefore say a fork "adds 2,800 listings" when it adds none.
 * The application URL is the same rung the real dedupe ladder joins on
 * (see `dedupe.ts`), so measuring here matches what ingestion would
 * actually do rather than approximating it.
 *
 * The id is reported alongside it but deliberately not trusted: a fork
 * keeps upstream ids, which flatters overlap, and a rewritten list
 * changes them, which hides it. The URL survives both.
 */
import "dotenv/config";

import {
  cleanApplicationUrl,
  rejectionReason,
} from "../src/server/ingestion/connectors/github-jobs";
import { resolveCountry } from "../src/server/ingestion/country";
import { classifyIndiaRelevance } from "../src/server/ingestion/india-relevance";
import { createHttpClient } from "../src/server/ingestion/http";

interface Candidate {
  key: string;
  repo: string;
  branch: string;
  path: string;
  /** Already ingested, so it forms the baseline rather than a candidate. */
  baseline?: boolean;
  licence: string;
}

/*
 * Only repositories that publish a structured file are listed. The brief
 * named three more — speedyapply/2027-SWE-College-Jobs,
 * lampzi/New-Grad-Jobs-India and JakkulaVeerababu/fresher-jobs-2027 —
 * and all three were checked: their repositories contain a README and
 * nothing else machine-readable (speedyapply keeps its data in a private
 * Supabase and renders Markdown tables from it). Parsing a rendered
 * table is the thing the brief asks to deprioritise, so they are
 * reported in the final write-up rather than probed here.
 *
 * zapplyjobs/* is also absent, and not for technical reasons: its terms
 * forbid resubmitting the listings to third-party aggregators, which is
 * what this project is. That needs their permission, not a parser.
 */
const CANDIDATES: Candidate[] = [
  {
    key: "simplifyinternships",
    repo: "SimplifyJobs/Summer2027-Internships",
    branch: "dev",
    path: ".github/scripts/listings.json",
    baseline: true,
    licence: "no LICENSE file; README invites reuse",
  },
  {
    key: "simplifynewgrad",
    repo: "SimplifyJobs/New-Grad-Positions",
    branch: "dev",
    path: ".github/scripts/listings.json",
    baseline: true,
    licence: "no LICENSE file; README invites reuse",
  },
  {
    key: "vanshinternships",
    repo: "vanshb03/Summer2027-Internships",
    branch: "dev",
    path: ".github/scripts/listings.json",
    licence: "MIT",
  },
  {
    key: "vanshnewgrad",
    repo: "vanshb03/New-Grad-2027",
    branch: "dev",
    path: ".github/scripts/listings.json",
    licence: "MIT",
  },
];

interface Listing {
  id?: string;
  title?: string;
  company_name?: string;
  url?: string;
  locations?: string[];
  active?: boolean;
  is_visible?: boolean;
  date_posted?: number;
}

interface Loaded {
  candidate: Candidate;
  total: number;
  open: number;
  rejected: Map<string, number>;
  /** Open listings only, keyed by cleaned application URL. */
  byUrl: Map<string, Listing>;
  ids: Set<string>;
  schemaProblems: string[];
}

function rawUrl(c: Candidate): string {
  return `https://raw.githubusercontent.com/${c.repo}/${c.branch}/${c.path}`;
}

/**
 * The join key: an application URL reduced to what identifies the posting.
 *
 * Host and path only, lower-cased, without a trailing slash. Two lists
 * routinely publish the same Greenhouse posting with different query
 * strings — one carries `gh_src`, another carries nothing — and treating
 * those as two jobs is exactly the error this script exists to avoid.
 * Query is dropped only for the comparison; the real connector keeps it,
 * because `gh_jid` and friends are load-bearing when you actually follow
 * the link.
 */
function joinKey(raw: string | undefined): string | null {
  const cleaned = cleanApplicationUrl(raw);
  if (!cleaned) return null;
  try {
    const url = new URL(cleaned);
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.hostname.toLowerCase().replace(/^www\./, "")}${path.toLowerCase()}`;
  } catch {
    return null;
  }
}

/** Fields the parser depends on, checked on a sample rather than assumed. */
function checkSchema(entries: Listing[]): string[] {
  const problems: string[] = [];
  const sample = entries.slice(0, 500);
  const required: (keyof Listing)[] = [
    "id",
    "title",
    "company_name",
    "url",
    "active",
    "is_visible",
  ];

  for (const field of required) {
    const missing = sample.filter((e) => e[field] === undefined).length;
    if (missing > 0) {
      problems.push(`${field} absent on ${missing}/${sample.length} sampled`);
    }
  }

  const badDates = sample.filter(
    (e) => e.date_posted !== undefined && typeof e.date_posted !== "number",
  ).length;
  if (badDates > 0) problems.push(`date_posted non-numeric on ${badDates}`);

  /*
   * Epoch seconds, not milliseconds. Getting this backwards puts every
   * posting date in 1970 or in the year 56,000, and the pipeline's date
   * guard drops both silently — so it is checked rather than trusted.
   */
  const dated = sample
    .map((e) => e.date_posted)
    .filter((d): d is number => typeof d === "number" && d > 0);
  if (dated.length > 0) {
    const median = dated.sort((a, b) => a - b)[Math.floor(dated.length / 2)]!;
    const asSeconds = new Date(median * 1000).getUTCFullYear();
    if (asSeconds < 2015 || asSeconds > 2035) {
      problems.push(
        `date_posted median ${median} reads as year ${asSeconds} in seconds — unit may differ`,
      );
    }
  }

  return problems;
}

async function load(candidate: Candidate): Promise<Loaded> {
  const http = createHttpClient({ minIntervalMs: 2000, timeoutMs: 60_000 });
  const data = await http.getJson<unknown>(rawUrl(candidate));

  if (!Array.isArray(data)) {
    throw new Error(`${candidate.repo} did not return a JSON array.`);
  }

  const entries = data as Listing[];
  const rejected = new Map<string, number>();
  const byUrl = new Map<string, Listing>();
  const ids = new Set<string>();

  for (const entry of entries) {
    const reason = rejectionReason(entry);
    if (reason) {
      rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
      continue;
    }
    const key = joinKey(entry.url);
    if (!key) {
      rejected.set("url not comparable", (rejected.get("url not comparable") ?? 0) + 1);
      continue;
    }
    // First wins, matching the store's "first source owns its fields" rule.
    if (!byUrl.has(key)) byUrl.set(key, entry);
    if (entry.id) ids.add(String(entry.id));
  }

  return {
    candidate,
    total: entries.length,
    open: byUrl.size,
    rejected,
    byUrl,
    ids,
    schemaProblems: checkSchema(entries),
  };
}

/**
 * Where a listing sits relative to India, using only what it states.
 *
 * The same classifier the pipeline uses, fed the same way: the first
 * published location as the location, every published location as the
 * text. Nothing is inferred from the repository's own focus — a tracker
 * that calls itself India-first still has to say India on the row.
 */
function placeOf(entry: Listing) {
  const locations = (entry.locations ?? []).filter(Boolean);
  const first = locations[0] ?? null;
  return classifyIndiaRelevance({
    location: first,
    country: first ? resolveCountry(first) : null,
    description: locations.join("; "),
    title: entry.title ?? null,
  });
}

async function main() {
  const loaded: Loaded[] = [];

  for (const candidate of CANDIDATES) {
    process.stdout.write(`Reading ${candidate.repo} … `);
    try {
      const result = await load(candidate);
      loaded.push(result);
      console.log(`${result.total} records, ${result.open} open and usable`);
    } catch (error) {
      console.log(`FAILED: ${error instanceof Error ? error.message : error}`);
    }
  }

  const baseline = loaded.filter((l) => l.candidate.baseline);
  const baselineUrls = new Set<string>();
  const baselineIds = new Set<string>();
  for (const b of baseline) {
    for (const k of b.byUrl.keys()) baselineUrls.add(k);
    for (const i of b.ids) baselineIds.add(i);
  }

  console.log("\n" + "=".repeat(78));
  console.log("SCHEMA");
  console.log("=".repeat(78));
  for (const l of loaded) {
    const problems = l.schemaProblems;
    console.log(
      `${l.candidate.repo}\n  ${problems.length === 0 ? "matches the Simplify shape on every checked field" : problems.join("; ")}`,
    );
  }

  console.log("\n" + "=".repeat(78));
  console.log("OVERLAP AGAINST THE TWO SIMPLIFY FEEDS WE ALREADY READ");
  console.log(`baseline: ${baselineUrls.size} distinct open application URLs`);
  console.log("=".repeat(78));

  for (const l of loaded) {
    if (l.candidate.baseline) continue;

    const unique: Listing[] = [];
    let shared = 0;
    for (const [key, entry] of l.byUrl) {
      if (baselineUrls.has(key)) shared++;
      else unique.push(entry);
    }

    const sharedIds = [...l.ids].filter((i) => baselineIds.has(i)).length;

    const tally = new Map<string, number>();
    for (const entry of unique) {
      const verdict = placeOf(entry);
      tally.set(verdict.relevance, (tally.get(verdict.relevance) ?? 0) + 1);
    }

    const pct = (n: number) =>
      l.open === 0 ? "0%" : `${((n / l.open) * 100).toFixed(1)}%`;

    console.log(`\n${l.candidate.repo}   [${l.candidate.licence}]`);
    console.log(`  records published        ${l.total}`);
    console.log(`  open, visible, usable    ${l.open}`);
    console.log(`  already held (by URL)    ${shared}  (${pct(shared)})`);
    console.log(`  already held (by id)     ${sharedIds}`);
    console.log(`  NOT held (by URL)        ${unique.length}  (${pct(unique.length)})`);
    console.log("  of which, placed by what the listing itself states:");
    for (const bucket of [
      "india",
      "remote-india",
      "global-india-eligible",
      "global",
      "unknown",
    ] as const) {
      console.log(`    ${bucket.padEnd(24)} ${tally.get(bucket) ?? 0}`);
    }

    const indiaRelevant =
      (tally.get("india") ?? 0) +
      (tally.get("remote-india") ?? 0) +
      (tally.get("global-india-eligible") ?? 0);
    console.log(
      `  → net-new and India-relevant: ${indiaRelevant}` +
        (indiaRelevant === 0
          ? "   (nothing an Indian reader could use that we lack)"
          : ""),
    );

    for (const [reason, count] of [...l.rejected].sort((a, b) => b[1] - a[1])) {
      console.log(`  rejected: ${count} — ${reason}`);
    }
  }

  console.log(
    "\nUnknown is reported as unknown. A listing whose location cannot be" +
      "\nplaced is never counted as India.",
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
