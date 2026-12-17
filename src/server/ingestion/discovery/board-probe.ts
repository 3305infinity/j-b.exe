import { getConnector } from "@/server/ingestion/registry";
import type { HttpClient, JobConnector } from "@/server/ingestion/types";

/**
 * Finds a company's ATS board by probing the ATS's own public API.
 *
 * ## Why this exists
 *
 * Indian fresher and internship hiring is concentrated on aggregators
 * whose terms forbid ingesting their listings — Freshersworld, Internshala,
 * Naukri and the rest are all recorded in `SOURCE_BLOCKERS` for exactly
 * that reason. The way to that coverage that does not require anyone's
 * permission is to go to the employer directly: most Indian tech employers
 * publish on Greenhouse, Lever, Ashby, SmartRecruiters, Workable or
 * Recruitee, all of which serve a free public JSON board.
 *
 * The missing step has always been the board token. `detectAts` solves it
 * when you already have a careers URL. This solves the case where all you
 * have is a company name, and it does so without a search API key: ATS
 * board tokens are overwhelmingly the company name with the punctuation
 * taken out, so the tokens can be guessed and then *verified* against the
 * live API. A guess that returns a real board with real jobs is no longer
 * a guess.
 *
 * ## Why it refuses to be clever
 *
 * The failure mode that matters is attributing one company's jobs to
 * another. `boards.greenhouse.io/zoho` returning 200 does not prove it
 * belongs to Zoho Corporation — board tokens are first-come-first-served
 * and short names collide. So:
 *
 *   - An *exact* slug (the company name, normalised) that verifies is
 *     accepted automatically.
 *   - Any looser variant is returned as a candidate needing review, never
 *     auto-registered.
 *   - A board with zero jobs is never accepted on any path. It proves the
 *     token resolves, not that it is the right company's.
 *
 * Nothing here is copied from a third party. The company name is a fact;
 * the board token is derived from it and confirmed first-hand against the
 * ATS. No aggregator's curated mapping is used, and none is needed.
 */

/** The ATSs that serve a free public board API, most common first. */
export const PROBE_SOURCES = [
  "greenhouse",
  "lever",
  "ashby",
  "smartrecruiters",
  "workable",
  "recruitee",
] as const;

/** Corporate suffixes that are never part of a board token. */
const SUFFIXES = [
  "private limited",
  "pvt ltd",
  "pvt. ltd.",
  "pvt",
  "limited",
  "ltd",
  "inc",
  "incorporated",
  "corporation",
  "corp",
  "llp",
  "llc",
  "gmbh",
  "technologies",
  "technology",
  "labs",
  "software",
  "solutions",
  "systems",
  "india",
];

function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/[&]/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Board tokens worth trying for a company, best first.
 *
 * The first entry is the exact normalised name with punctuation removed —
 * the only one eligible for automatic acceptance. Everything after it
 * drops a corporate suffix or a word, which is where a collision with an
 * unrelated company becomes possible, so those are review-only.
 */
export function candidateSlugs(companyName: string): string[] {
  const base = normalize(companyName);
  if (!base) return [];

  const out: string[] = [];
  const push = (value: string) => {
    const slug = value.replace(/\s+/g, "");
    if (slug.length >= 2 && slug.length <= 60 && !out.includes(slug)) {
      out.push(slug);
    }
  };

  // Exact, in both the joined and hyphenated spellings ATSs use.
  push(base);
  const hyphen = base.replace(/\s+/g, "-");
  if (hyphen !== base.replace(/\s+/g, "") && !out.includes(hyphen)) {
    out.push(hyphen);
  }

  // Progressively drop trailing corporate suffixes: "Zoho Corporation
  // Private Limited" -> "zoho corporation" -> "zoho".
  let trimmed = base;
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of SUFFIXES) {
      if (trimmed.endsWith(` ${suffix}`)) {
        trimmed = trimmed.slice(0, -(suffix.length + 1)).trim();
        push(trimmed);
        changed = true;
        break;
      }
    }
  }

  // A single leading word, for the many companies whose token is just that.
  const first = base.split(" ")[0];
  if (first && first.length >= 3) push(first);

  return out;
}

export interface BoardCandidate {
  companyName: string;
  sourceId: string;
  boardIdentifier: string;
  jobCount: number;
  /** True only for the exact normalised name. See the file header. */
  exact: boolean;
  evidence: string;
}

export interface ProbeOutcome {
  /** Verified and unambiguous: safe to register without a human. */
  accepted: BoardCandidate | null;
  /** Verified but derived from a looser slug: needs review first. */
  review: BoardCandidate[];
  /** Every slug/ATS pair that was tried and did not resolve. */
  attempted: number;
}

/**
 * Probe one company across the public ATS boards.
 *
 * Stops at the first exact match — the common case costs a single request.
 * Loose variants are collected rather than returned eagerly, so a caller
 * can see that two different ATSs both claim the name, which is the signal
 * that neither should be trusted without a look.
 */
export async function probeCompany(
  companyName: string,
  http: HttpClient,
  options: { sources?: readonly string[]; signal?: AbortSignal } = {},
): Promise<ProbeOutcome> {
  const slugs = candidateSlugs(companyName);
  const sources = options.sources ?? PROBE_SOURCES;
  const review: BoardCandidate[] = [];
  let attempted = 0;

  const connectors = sources
    .map((id) => getConnector(id))
    .filter((c): c is JobConnector => Boolean(c?.probeBoard));

  for (const [rank, slug] of slugs.entries()) {
    const exact = rank === 0;

    for (const connector of connectors) {
      if (options.signal?.aborted) break;

      const valid = connector.validateBoard(slug);
      if (!valid.ok) continue;

      attempted++;
      let result;
      try {
        result = await connector.probeBoard!(slug, http);
      } catch {
        // A probe that throws is a dead slug, not a failed run. The next
        // candidate is tried; nothing is recorded.
        continue;
      }

      /*
       * Zero jobs is a rejection, not a weak accept. Several ATSs answer
       * 200 with an empty array for tokens that do not exist, so an empty
       * board is indistinguishable from a wrong guess — and a board with
       * no jobs would contribute nothing even if it were right.
       */
      if (!result.ok || !result.jobCount) continue;

      const candidate: BoardCandidate = {
        companyName,
        sourceId: connector.meta.id,
        boardIdentifier: slug,
        jobCount: result.jobCount,
        exact,
        evidence: `${connector.meta.id} board "${slug}" answered with ${result.jobCount} live posting(s)`,
      };

      if (exact) return { accepted: candidate, review, attempted };
      review.push(candidate);
    }
  }

  return { accepted: null, review, attempted };
}
