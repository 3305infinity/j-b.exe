/**
 * Gate 4 pilot: discover employers' own careers sites, then crawl the
 * ones that publish for machines — through the existing pipeline.
 *
 *     npm run careers                    # discover and report, change nothing
 *     npm run careers -- --promote       # persist leads and register boards
 *     npm run careers -- --crawl         # also crawl the registered boards
 *     npm run careers -- --companies "Zepto,Zerodha"
 *
 * The path, which is the Gate 2 path with one new step at the front:
 *
 *   discoverCompanyCareers   (name -> confirmed domain -> careers page)
 *     -> approveFromDiscovery        (publication for machines -> policy)
 *     -> careersLeadFrom             (the existing lead model)
 *     -> recordDiscoveredCompany     (existing upsert, existing rediscovery)
 *     -> evaluateLead                (existing promote / pending / reject)
 *     -> promoteDiscoveredCompany    (existing guarded board registration)
 *     -> runSync                     (existing normalize / dedupe / lifecycle)
 *          -> careersConnector -> authorize -> crawlFetch -> extractors
 *
 * Only the first two steps are new. Nothing downstream of the lead knows
 * that this company was found on its own website rather than on an ATS.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import {
  approvedEmployers,
  employerSourceId,
} from "../src/server/crawler/employer-policies";
import {
  discoverCompanyCareers,
  isMachineReadable,
  type CompanyCareersDiscovery,
} from "../src/server/discovery/careers";
import {
  approveFromDiscovery,
  atsLeadFromCareersPage,
  careersLeadFrom,
  employerSlug,
} from "../src/server/discovery/careers-leads";
import {
  evaluateLead,
  shouldReconsider,
  type LeadEvidence,
  type LeadRecord,
} from "../src/server/discovery/leads";
import { createProbeClient } from "../src/server/discovery/probe-fetch";
import { getConnector } from "../src/server/ingestion/registry";
import { createHttpClient } from "../src/server/ingestion/http";
import { classifyIndiaRelevance, tallyRelevance } from "../src/server/ingestion/india-relevance";
import { runSync } from "../src/server/ingestion/pipeline";
import { PrismaIngestionStore } from "../src/server/ingestion/store/prisma-store";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const promote = process.argv.includes("--promote");
const crawl = process.argv.includes("--crawl");

/**
 * A separate client for probing ATS boards found on careers pages.
 *
 * Not the discovery probe client: that one is budgeted for walking an
 * employer's own site and paced at three seconds for it. An ATS board is
 * a different host with its own published API and its own policy, so it
 * gets the ordinary ingestion client the ATS prober already uses.
 */
const atsHttp = createHttpClient({ minIntervalMs: 500, timeoutMs: 15_000 });

/**
 * The pilot cohort.
 *
 * The companies Gate 3's ATS prober could not resolve, which is the whole
 * reason this gate exists — plus a few more Indian employers hiring for
 * the roles this project is for. Small enough that every discovery and
 * every resulting row can be read by eye.
 *
 * None of them is assumed to have a custom careers site. That is the
 * question the run answers.
 */
const DEFAULT_COMPANIES = [
  "Zepto",
  "Zerodha",
  "PhonePe",
  "Razorpay",
  "BrowserStack",
  "Urban Company",
  "Dream11",
  "Lenskart",
  "Juspay",
  "Rapido",
  "ShareChat",
  "Meesho",
  "CRED",
  "Groww",
  "Postman",
  "Chargebee",
];

/**
 * The cohort, optionally with a known domain per company.
 *
 * `--companies "Zepto=zeptonow.com,Zerodha"` — because guessing a domain
 * from a name is exactly as reliable as guessing an ATS token from one,
 * which is to say not very: Zepto trade as zeptonow.com and nothing in
 * their name says so. An operator-supplied domain is knowledge, not
 * inference, and it is still checked against the page's own content
 * before anything is fetched from it.
 */
function companies(): { name: string; domains?: string[] }[] {
  const flag = process.argv.indexOf("--companies");
  const raw =
    flag >= 0 && process.argv[flag + 1]
      ? process.argv[flag + 1]!.split(",").map((c) => c.trim()).filter(Boolean)
      : DEFAULT_COMPANIES;

  return raw.map((entry) => {
    const [name, domain] = entry.split("=").map((p) => p.trim());
    return domain ? { name: name!, domains: [domain] } : { name: name! };
  });
}

/**
 * How many postings one board may read in this run.
 *
 * Small by default, because this is a pilot: a careers site is read one
 * posting page at a time, three seconds apart, and the first run against
 * a real employer should be something a person can read in full before
 * deciding whether to widen it.
 */
function perBoardLimit(): number {
  const flag = process.argv.indexOf("--limit");
  const value = flag >= 0 ? Number(process.argv[flag + 1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : 15;
}

interface DomainReport {
  company: string;
  domain: string | null;
  discoveryMethod: string;
  authorization: string;
  pagesFetched: number;
  extractionMethod: string;
  completeness: string;
  extracted: number;
  created: number;
  updated: number;
  duplicatesMerged: number;
  indiaRelevant: number;
  unknownOrRejected: number;
  failures: string[];
}

async function main() {
  const names = companies();
  console.log(
    `Careers-site discovery pilot — ${names.length} compan${names.length === 1 ? "y" : "ies"}\n` +
      `mode: ${promote ? (crawl ? "discover, promote and crawl" : "discover and promote") : "discover only (nothing is written)"}\n`,
  );

  const store = new PrismaIngestionStore(prisma);
  if (promote) {
    // The `careers` source must exist before a board can reference it.
    // Idempotent, and it refreshes nothing an operator has chosen.
    await store.seedRegistry();
  }
  const reports: DomainReport[] = [];
  const discoveries: CompanyCareersDiscovery[] = [];
  /** ATS boards found by link from an employer's own careers page. */
  const atsLeads: LeadRecord[] = [];

  /* ---------------------------- discovery --------------------------- */

  for (const { name, domains } of names) {
    const slug = employerSlug(name);
    const probe = createProbeClient({ minIntervalMs: 3000 });

    console.log(`\n${name}`);
    let discovery: CompanyCareersDiscovery;
    try {
      discovery = await discoverCompanyCareers(name, probe.http, { domains });
    } catch (error) {
      console.log(`  discovery failed: ${describe(error)}`);
      reports.push(blank(name, slug, [describe(error)]));
      continue;
    }
    discoveries.push(discovery);

    for (const attempt of discovery.attempts) {
      console.log(`    ${attempt.url}  →  ${attempt.outcome}`);
    }

    const report = blank(name, slug, []);
    report.domain = discovery.domain;
    report.pagesFetched = probe.used();

    if (!discovery.domain) {
      report.discoveryMethod = "no candidate domain confirmed itself as this company";
      report.authorization = "not sought — the domain was never confirmed";
      reports.push(report);
      console.log(`  → ${report.discoveryMethod}`);
      continue;
    }

    report.discoveryMethod = `domain ${discovery.domain} confirmed from its own page; ${discovery.finding?.kind ?? "nothing"} at ${discovery.careersUrl ?? "no careers page"}`;

    /*
     * An ATS link on the employer's own careers page.
     *
     * This connector cannot read such a board — that is the ATS
     * connectors' job — but the link itself is the best ownership
     * evidence discovery produces, and it used to be reported and then
     * dropped. Razorpay is the case in point: no name-derived token
     * resolves for them, while their careers page names
     * greenhouse/razorpaysoftwareprivatelimited outright.
     *
     * So the hint is turned into an ordinary lead and put through the
     * ordinary rules. Nothing is promoted here that `evaluateLead` would
     * not promote from any other source.
     */
    for (const hint of discovery.atsHints) {
      const label = `${hint.sourceId}/${hint.boardId}`;
      const connector = getConnector(hint.sourceId);
      if (!connector?.probeBoard) {
        report.failures.push(`Careers page links to ${label}, which has no probe.`);
        continue;
      }

      const atsLead = await atsLeadFromCareersPage({
        companyName: name,
        careersPageUrl: discovery.careersUrl ?? `https://${discovery.domain}`,
        domain: discovery.domain,
        hint,
        probe: (sourceId, boardId) =>
          getConnector(sourceId)!.probeBoard!(boardId, atsHttp),
      });

      if (!atsLead) {
        report.failures.push(`Careers page links to ${label}, but that board did not answer.`);
        console.log(`  → ATS link ${label}: board did not answer`);
        continue;
      }

      atsLeads.push(atsLead);
      const atsDecision = evaluateLead(atsLead);
      console.log(
        `  → ATS link ${label}: ${atsLead.evidence.jobCount} posting(s), ${atsDecision.action} — ${atsDecision.why}`,
      );
      report.failures.push(
        `Careers page links to ${label} (${atsLead.evidence.jobCount} live posting(s)); handled as an ATS lead, not by this connector.`,
      );
    }

    const approval = approveFromDiscovery(discovery);
    if ("refused" in approval) {
      report.authorization = `NOT APPROVED — ${approval.refused}`;
      report.extractionMethod = discovery.finding?.kind ?? "none";
      reports.push(report);
      console.log(`  → not approved: ${approval.refused}`);
      continue;
    }

    report.authorization = `APPROVED as ${approval.sourceId}`;
    report.extractionMethod = discovery.finding!.kind;
    console.log(`  → approved: ${approval.sourceId} (${discovery.finding!.detail})`);

    const lead = careersLeadFrom(discovery);
    if (!lead) {
      reports.push(report);
      continue;
    }

    const decision = evaluateLead(lead);
    console.log(`  → ${decision.action}: ${decision.why}`);

    if (!promote) {
      report.completeness = "not run — discovery only";
      reports.push(report);
      continue;
    }

    /* ------------------------- persist the lead ------------------------ */

    const recorded = await store.recordDiscoveredCompany(lead);
    const previous = (recorded.previousEvidence ?? null) as LeadEvidence | null;

    if (recorded.promotedAt) {
      console.log("  → already a registered board; the lead was updated, not duplicated");
    } else if (decision.action !== "promote") {
      console.log("  → held for review; no board registered");
      report.completeness = "not crawled — lead held";
      reports.push(report);
      continue;
    } else if (previous && !shouldReconsider(previous, lead.evidence)) {
      console.log("  → unchanged since the last look; not re-promoted");
    }

    if (decision.action === "promote" && !recorded.promotedAt) {
      const board = await store.promoteDiscoveredCompany(recorded.id);
      console.log(`  → registered board ${board?.sourceId}/${board?.boardIdentifier}`);
    }

    if (!crawl) {
      report.completeness = "not run — pass --crawl";
      reports.push(report);
      continue;
    }

    /* ----------------------------- crawl ------------------------------ */

    const before = await countFor(slug);
    const sync = await runSync({
      sourceId: "careers",
      store,
      boardIdentifiers: [slug],
      limitPerBoard: perBoardLimit(),
      onLog: (level, message) => {
        if (level === "error" || level === "warn") console.log(`    [${level}] ${message}`);
      },
    });

    report.extracted = sync.itemsFetched;
    report.created = sync.itemsCreated;
    report.updated = sync.itemsUpdated;
    report.duplicatesMerged = sync.duplicatesMerged;
    report.completeness =
      sync.status === "SUCCESS"
        ? `complete — ${sync.boardsSucceeded}/${sync.boardsAttempted} board(s), ${sync.itemsClosed} closed`
        : `${sync.status} — nothing closed`;
    report.failures.push(...sync.warnings.slice(0, 5));
    if (sync.error) report.failures.push(sync.error);

    console.log(
      `  → crawl ${sync.status}: ${sync.itemsFetched} fetched, ${sync.itemsCreated} created, ` +
        `${sync.itemsUpdated} updated, ${sync.duplicatesMerged} merged, ${sync.itemsClosed} closed`,
    );

    /* --------------------- what actually landed ------------------------ */

    const rows = await listingsFor(slug);
    const verdicts = rows.map((r) =>
      classifyIndiaRelevance({
        location: r.location,
        country: r.country,
        city: r.city,
        workMode: r.mode,
        title: r.title,
        description: r.descriptionText,
      }),
    );
    const tally = tallyRelevance(verdicts);
    report.indiaRelevant = tally.india + tally["remote-india"];
    report.unknownOrRejected = tally.unknown;

    console.log(
      `  → in the database: ${rows.length} listing(s) — ` +
        Object.entries(tally)
          .filter(([, n]) => n > 0)
          .map(([k, n]) => `${n} ${k}`)
          .join(", "),
    );
    console.log(`     (${before} before this run)`);

    for (const row of rows.slice(0, 3)) {
      console.log(`     "${row.title}" — ${row.location ?? "location not stated"} — ${row.url ?? "no url"}`);
    }

    reports.push(report);
  }

  /* ----------------------------- report ----------------------------- */

  console.log("\n\nPer-domain report\n" + "=".repeat(78));
  for (const r of reports) {
    console.log(`\n${r.company}${r.domain ? ` (${r.domain})` : ""}`);
    console.log(`  discovery method       ${r.discoveryMethod}`);
    console.log(`  authorization          ${r.authorization}`);
    console.log(`  pages fetched          ${r.pagesFetched}`);
    console.log(`  extraction method      ${r.extractionMethod}`);
    console.log(`  completeness           ${r.completeness}`);
    console.log(`  opportunities extracted ${r.extracted}`);
    console.log(`  new unique             ${r.created}`);
    console.log(`  existing updated       ${r.updated}`);
    console.log(`  duplicates merged      ${r.duplicatesMerged}`);
    console.log(`  India-relevant         ${r.indiaRelevant}`);
    console.log(`  unknown / rejected     ${r.unknownOrRejected}`);
    if (r.failures.length) {
      console.log(`  failures & limits`);
      for (const f of r.failures) console.log(`    - ${f}`);
    }
  }

  const totals = reports.reduce(
    (a, r) => ({
      created: a.created + r.created,
      extracted: a.extracted + r.extracted,
      india: a.india + r.indiaRelevant,
      merged: a.merged + r.duplicatesMerged,
    }),
    { created: 0, extracted: 0, india: 0, merged: 0 },
  );

  /* ------------- ATS boards linked from careers pages ------------- */

  let atsPromoted = 0;
  let atsHeld = 0;

  if (atsLeads.length > 0) {
    console.log("\n\nATS boards linked from these careers pages\n" + "=".repeat(78));

    for (const lead of atsLeads) {
      const decision = evaluateLead(lead);
      const label = `${lead.detectedAts}/${lead.detectedBoardId}`;
      console.log(`\n${lead.name} -> ${label}`);
      console.log(`  evidence      ${lead.evidence.probe}`);
      console.log(`  grade         ${lead.evidence.grade} (${lead.confidence})`);
      console.log(`  authorization ${lead.evidence.authorization}`);
      console.log(`  decision      ${decision.action} — ${decision.why}`);

      if (!promote) continue;

      const recorded = await store.recordDiscoveredCompany(lead);
      if (recorded.promotedAt) {
        console.log("  → already a registered board; the lead was updated, not duplicated");
        continue;
      }
      if (decision.action !== "promote") {
        atsHeld++;
        console.log("  → held for review; no board registered");
        continue;
      }
      const board = await store.promoteDiscoveredCompany(recorded.id);
      if (board) {
        atsPromoted++;
        console.log(`  → registered ${board.sourceId}/${board.boardIdentifier}`);
      } else {
        atsHeld++;
        console.log("  → promotion refused by the store guard");
      }
    }
  }

  const machineReadable = discoveries.filter(
    (d) => d.finding && isMachineReadable(d.finding.kind),
  ).length;
  const jsRendered = discoveries.filter((d) => d.finding?.kind === "js-rendered").length;
  const linksOnly = discoveries.filter((d) => d.finding?.kind === "links").length;
  const noDomain = discoveries.filter((d) => !d.domain).length;

  console.log("\n\nSummary\n" + "=".repeat(78));
  console.log(`  companies probed              ${names.length}`);
  console.log(`  domains confirmed             ${discoveries.length - noDomain}`);
  console.log(`  publish for machines          ${machineReadable}  (approved)`);
  console.log(`  link lists only               ${linksOnly}  (held — inference is not an invitation)`);
  console.log(`  client-rendered               ${jsRendered}  (JS_RENDER_REQUIRED; no browser in this gate)`);
  console.log(`  employers currently approved  ${approvedEmployers().length}`);
  console.log(`  ATS boards linked from pages  ${atsLeads.length}  (promoted ${atsPromoted}, held ${atsHeld})`);
  console.log(`  opportunities extracted       ${totals.extracted}`);
  console.log(`  NEW UNIQUE OPPORTUNITIES      ${totals.created}`);
  console.log(`  duplicates merged             ${totals.merged}`);
  console.log(`  India-relevant                ${totals.india}`);

  await prisma.$disconnect();
}

function blank(company: string, slug: string, failures: string[]): DomainReport {
  return {
    company,
    domain: null,
    discoveryMethod: "—",
    authorization: `none; ${employerSourceId(slug)} has no policy`,
    pagesFetched: 0,
    extractionMethod: "—",
    completeness: "not run",
    extracted: 0,
    created: 0,
    updated: 0,
    duplicatesMerged: 0,
    indiaRelevant: 0,
    unknownOrRejected: 0,
    failures,
  };
}

/**
 * Listings currently attributed to this employer board.
 *
 * Found through the board's own company link rather than by assuming the
 * employer slug equals the company slug — they are produced by different
 * normalisers and for HCL Technologies they differ ("hcl-technologies"
 * against "hcl"), which made the first pilot report zero listings for a
 * crawl that had just created eleven.
 */
async function listingsFor(slug: string) {
  const board = await prisma.sourceBoard.findFirst({
    where: { sourceId: "careers", boardIdentifier: slug },
    select: { companyId: true },
  });

  const rows = await prisma.opportunity.findMany({
    where: {
      sources: { some: { sourceId: "careers" } },
      ...(board?.companyId ? { companyId: board.companyId } : {}),
    },
    select: {
      title: true,
      location: true,
      city: true,
      country: true,
      mode: true,
      descriptionText: true,
      sources: { select: { externalUrl: true }, take: 1 },
    },
    take: 200,
  });
  return rows.map((r) => ({ ...r, url: r.sources[0]?.externalUrl ?? null }));
}

async function countFor(slug: string): Promise<number> {
  const board = await prisma.sourceBoard.findFirst({
    where: { sourceId: "careers", boardIdentifier: slug },
    select: { companyId: true },
  });
  return prisma.opportunity.count({
    where: {
      sources: { some: { sourceId: "careers" } },
      ...(board?.companyId ? { companyId: board.companyId } : {}),
    },
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

void main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exitCode = 1;
});
