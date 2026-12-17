/**
 * Gate 3 pilot: automatic discovery, then one real crawl through the
 * shared Gate 2 architecture.
 *
 *     npm run pilot                 # discover and report, change nothing
 *     npm run pilot -- --promote    # persist leads and promote exact matches
 *     npm run pilot -- --crawl      # also crawl the promoted boards
 *
 * Deliberately small. The point is not volume — it is to run the whole
 * path once, on employers we are allowed to read, and be able to inspect
 * every row that results.
 *
 * The path is:
 *
 *   probeCompany            (company name -> verified ATS board)
 *     -> leadFrom           (grade + Gate 2 authorization status)
 *     -> recordDiscoveredCompany   (existing lead model, upsert)
 *     -> evaluateLead       (promote / pending / reject)
 *     -> promoteDiscoveredCompany  (existing board registration)
 *     -> runSync with a gated fetchImpl
 *          -> authorize -> crawlFetch -> existing connector
 *          -> existing normalize / dedupe / Opportunity + OpportunitySource
 *     -> CrawlTracker completeness -> closure authority
 *
 * Nothing in that chain is new except the grading, the authorization gate
 * and the completeness check. Ingestion itself is untouched.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { closureAuthority } from "../src/server/crawler/completeness";
import { createGatedFetch } from "../src/server/crawler/gated-fetch";
import {
  evaluateLead,
  leadsFrom,
  shouldReconsider,
  type LeadEvidence,
  type LeadRecord,
} from "../src/server/discovery/leads";
import { probeCompany } from "../src/server/ingestion/discovery/board-probe";
import { createHttpClient } from "../src/server/ingestion/http";
import { runSync } from "../src/server/ingestion/pipeline";
import { PrismaIngestionStore } from "../src/server/ingestion/store/prisma-store";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const promote = process.argv.includes("--promote");
const crawl = process.argv.includes("--crawl");

/**
 * The pilot cohort.
 *
 * Indian employers not already on the board registry, so that what the
 * run reports as discovered is genuinely discovered rather than
 * rediscovered. Kept small enough that every lead and every resulting row
 * can be read by eye.
 *
 * Override with `--companies "A,B,C"` to probe a different set.
 */
const DEFAULT_COMPANIES = [
  "Zepto",
  "Zerodha",
  "Urban Company",
  "Dream11",
  "PhonePe",
  "Lenskart",
  "Juspay",
  "Sprinklr",
  "Rapido",
  "ShareChat",
  "Jupiter",
  "Tekion",
  "Zluri",
  "Hevo Data",
  "Setu",
  "Yubi",
];

function cohort(): string[] {
  const flag = process.argv.indexOf("--companies");
  if (flag === -1) return DEFAULT_COMPANIES;
  const raw = process.argv[flag + 1] ?? "";
  const names = raw
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
  return names.length > 0 ? names : DEFAULT_COMPANIES;
}

const COMPANIES = cohort();

function heading(t: string) {
  console.log(`\n\x1b[1m${t}\x1b[0m`);
}

async function main() {
  const store = new PrismaIngestionStore(prisma);
  const http = createHttpClient({ minIntervalMs: 500, timeoutMs: 15_000 });

  /* ------------------------- 1. discovery ------------------------- */

  heading("1. Probing companies for their own ATS boards");

  const leads: LeadRecord[] = [];
  let probes = 0;

  for (const company of COMPANIES) {
    let outcome;
    try {
      outcome = await probeCompany(company, http);
    } catch (error) {
      console.log(`  ERR  ${company}: ${String(error).slice(0, 70)}`);
      continue;
    }
    probes += outcome.attempted;

    const found = leadsFrom(outcome, "name-probe");
    leads.push(...found);

    if (found.length === 0) {
      console.log(`  --   ${company}: no board resolved`);
      continue;
    }
    for (const l of found) {
      console.log(
        `  ${l.evidence.grade === "exact" ? "OK  " : "RVW "} ${company} -> ${l.detectedAts}/${l.detectedBoardId} (${l.evidence.jobCount} postings)`,
      );
    }
  }

  console.log(
    `\n  ${COMPANIES.length} companies, ${probes} probes, ${leads.length} lead(s)`,
  );

  /* ------------------------ 2. evaluation ------------------------ */

  heading("2. Grading and authorization");

  const decisions = leads.map((lead) => ({ lead, decision: evaluateLead(lead) }));
  const toPromote = decisions.filter((d) => d.decision.action === "promote");
  const pending = decisions.filter((d) => d.decision.action === "pending");
  const rejected = decisions.filter((d) => d.decision.action === "reject");

  console.log(`  promote: ${toPromote.length}   pending: ${pending.length}   reject: ${rejected.length}`);
  for (const { lead, decision } of pending) {
    console.log(`  PENDING ${lead.name} (${lead.detectedBoardId}): ${decision.why}`);
  }
  for (const { lead, decision } of rejected) {
    console.log(`  REJECT  ${lead.name} (${lead.detectedBoardId}): ${decision.why}`);
  }

  if (!promote) {
    console.log("\nDry run. Pass --promote to persist leads and register boards.");
    return;
  }

  /* ------------------- 3. persist and promote ------------------- */

  heading("3. Persisting leads");

  const promotedBoards: { sourceId: string; boardIdentifier: string; company: string }[] = [];
  let recorded = 0;
  let alreadyPromoted = 0;
  let unchanged = 0;
  let newBoards = 0;

  for (const { lead, decision } of decisions) {
    const ref = await store.recordDiscoveredCompany({
      name: lead.name,
      domain: lead.domain,
      careersUrl: lead.careersUrl,
      detectedAts: lead.detectedAts,
      detectedBoardId: lead.detectedBoardId,
      confidence: lead.confidence,
      discoveredVia: lead.discoveredVia,
      evidence: lead.evidence,
    });
    recorded++;

    const previous = (ref.previousEvidence ?? null) as LeadEvidence | null;
    if (previous && !shouldReconsider(previous, lead.evidence)) {
      /*
       * Seen before, nothing has changed. Re-deciding it would just put
       * the same answer back on the pile every sweep.
       */
      unchanged++;
      if (ref.promotedAt === null) continue;
    }

    if (decision.action !== "promote") continue;

    if (ref.promotedAt !== null) {
      alreadyPromoted++;
      promotedBoards.push({
        sourceId: lead.detectedAts,
        boardIdentifier: lead.detectedBoardId,
        company: lead.name,
      });
      continue;
    }

    /*
     * Whether the board already existed decides what this run may claim.
     * `addBoard` upserts, so after promotion a pre-existing board is
     * indistinguishable from one this run created — and reporting a
     * rediscovered employer as a discovered one would overstate what
     * automatic discovery actually achieved.
     */
    const preExisting = await prisma.sourceBoard.findFirst({
      where: {
        sourceId: lead.detectedAts,
        boardIdentifier: lead.detectedBoardId,
      },
      select: { createdAt: true },
    });

    try {
      const board = await store.promoteDiscoveredCompany(ref.id);
      if (board) {
        console.log(
          preExisting
            ? `  linked   ${lead.name} -> ${lead.detectedAts}/${lead.detectedBoardId} (board already registered ${preExisting.createdAt.toISOString().slice(0, 10)})`
            : `  NEW      ${lead.name} -> ${lead.detectedAts}/${lead.detectedBoardId}`,
        );
        if (!preExisting) newBoards++;
        promotedBoards.push({
          sourceId: lead.detectedAts,
          boardIdentifier: lead.detectedBoardId,
          company: lead.name,
        });
      }
    } catch (error) {
      // The store's guard refused. Report it; never work around it.
      console.log(`  BLOCKED ${lead.name}: ${String(error)}`);
    }
  }

  console.log(
    `  ${recorded} lead(s) persisted; ${promotedBoards.length - alreadyPromoted} promoted (${newBoards} board(s) the registry did not already have), ${alreadyPromoted} lead(s) promoted previously, ${unchanged} unchanged since last sweep.`,
  );

  if (!crawl) {
    console.log("\nPass --crawl to run the pilot crawl through the Gate 2 pipeline.");
    return;
  }

  /* ------------------------- 4. the crawl ------------------------- */

  heading("4. Crawling promoted boards through the Gate 2 pipeline");

  const before = await prisma.opportunity.count();
  const beforeIndia = await prisma.opportunity.count({ where: { country: "India" } });

  for (const board of promotedBoards) {
    const gated = createGatedFetch(board.sourceId, {
      method: "public-api",
      onLog: (m) => console.log(`      ${m}`),
    });

    let result;
    try {
      result = await runSync({
        sourceId: board.sourceId,
        boardIdentifiers: [board.boardIdentifier],
        store,
        // The whole bridge: every connector request now goes through the
        // authorization gate and crawlFetch.
        fetchImpl: gated.fetchImpl,
      });
    } catch (error) {
      gated.tracker.abort(String(error));
      console.log(`  ${board.company}: THREW ${String(error).slice(0, 100)}`);
      continue;
    }

    gated.tracker.finish();
    const completeness = gated.tracker.report();
    const authority = closureAuthority(
      completeness,
      result.itemsFetched > 0 ? ["seen"] : [],
    );

    console.log(
      `\n  ${board.company} (${board.sourceId}/${board.boardIdentifier})`,
    );
    /*
     * Only the fetch-side counters, because those are the ones this
     * bridge owns. Extraction and ingestion happen inside the connector
     * and the pipeline, and are reported from `result` below; printing
     * the crawler's own extraction counters here would read as "zero
     * extracted" when the real answer is "counted elsewhere".
     */
    const m = gated.metrics;
    console.log(
      `    fetch: ${m.pagesFetched} ok, ${m.pagesNotModified} not-modified, ${m.pagesDenied} denied, ${m.pagesFailed} failed, ${m.retries} retries`,
    );
    console.log(
      `    sync: ${result.status} fetched=${result.itemsFetched} created=${result.itemsCreated} updated=${result.itemsUpdated} unchanged=${result.itemsUnchanged} merged=${result.duplicatesMerged} rejected=${result.itemsRejected}`,
    );
    console.log(
      `    completeness: ${completeness.complete ? "COMPLETE" : `INCOMPLETE (${completeness.reasons.join(", ")})`}`,
    );
    console.log(
      `    closures: ${authority.mayClose ? "permitted" : `WITHHELD — ${authority.why}`}`,
    );
    for (const w of result.warnings.slice(0, 2)) console.log(`    warn: ${w}`);
    if (result.error) console.log(`    error: ${result.error}`);
  }

  /* --------------------------- 5. result --------------------------- */

  heading("5. What the pilot added");

  const after = await prisma.opportunity.count();
  const afterIndia = await prisma.opportunity.count({ where: { country: "India" } });

  console.log(`  opportunities: ${before} -> ${after}  (+${after - before})`);
  console.log(`  India:         ${beforeIndia} -> ${afterIndia}  (+${afterIndia - beforeIndia})`);

  const sinceCutoff = new Date(Date.now() - 60 * 60 * 1000);
  const fresh = await prisma.opportunity.findMany({
    where: { createdAt: { gte: sinceCutoff } },
    select: { type: true, country: true, location: true, title: true },
  });

  const byType = new Map<string, number>();
  const byPlace = { india: 0, remote: 0, global: 0, unknown: 0 };
  for (const o of fresh) {
    byType.set(o.type, (byType.get(o.type) ?? 0) + 1);
    if (o.country === "India") byPlace.india++;
    else if (!o.country && /remote/i.test(o.location ?? "")) byPlace.remote++;
    else if (o.country) byPlace.global++;
    else byPlace.unknown++;
  }

  console.log(`\n  new rows in the last hour: ${fresh.length}`);
  for (const [t, n] of [...byType].sort((a, b) => b[1] - a[1])) {
    console.log(`    ${t.padEnd(12)} ${n}`);
  }
  console.log(
    `\n  location evidence: India=${byPlace.india} remote=${byPlace.remote} global=${byPlace.global} unknown=${byPlace.unknown}`,
  );
}

void main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().then(() => process.exit()));
