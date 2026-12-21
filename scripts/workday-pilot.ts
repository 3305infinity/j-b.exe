/**
 * Validate and pilot Workday boards.
 *
 *     npm run workday-pilot --all                # check every candidate
 *     npm run workday-pilot -- --ingest adobe,paypal
 *
 * Validation is a real request to the real endpoint. A board is a
 * candidate until it answers with postings; the brief's table of
 * tenant/instance/site values is a list of guesses to check, not a list
 * of boards to trust.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { SOURCE_META } from "../src/lib/sources/catalog";
import {
  formatBoardIdentifier,
  indiaLocationFacets,
  WORKDAY_RESULT_CEILING,
  type WorkdayBoard,
} from "../src/server/ingestion/connectors/workday";
import { createHttpClient } from "../src/server/ingestion/http";
import { runSync } from "../src/server/ingestion/pipeline";
import { getConnector } from "../src/server/ingestion/registry";
import { PrismaIngestionStore } from "../src/server/ingestion/store/prisma-store";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** The brief's candidates. Each is checked, not assumed. */
const CANDIDATES: { key: string; company: string; board: WorkdayBoard; careers: string }[] = [
  { key: "adobe", company: "Adobe", board: { tenant: "adobe", instance: "wd5", site: "external_experienced" }, careers: "https://adobe.wd5.myworkdayjobs.com/external_experienced" },
  { key: "salesforce", company: "Salesforce", board: { tenant: "salesforce", instance: "wd12", site: "External_Career_Site" }, careers: "https://salesforce.wd12.myworkdayjobs.com/External_Career_Site" },
  { key: "nvidia", company: "NVIDIA", board: { tenant: "nvidia", instance: "wd5", site: "NVIDIAExternalCareerSite" }, careers: "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite" },
  { key: "paypal", company: "PayPal", board: { tenant: "paypal", instance: "wd1", site: "jobs" }, careers: "https://paypal.wd1.myworkdayjobs.com/jobs" },
  { key: "cisco", company: "Cisco", board: { tenant: "cisco", instance: "wd5", site: "Cisco_Careers" }, careers: "https://cisco.wd5.myworkdayjobs.com/Cisco_Careers" },
  { key: "mastercard", company: "Mastercard", board: { tenant: "mastercard", instance: "wd1", site: "CorporateCareers" }, careers: "https://mastercard.wd1.myworkdayjobs.com/CorporateCareers" },
];

interface Verdict {
  key: string;
  company: string;
  identifier: string;
  ok: boolean;
  total: number | null;
  truncated: boolean;
  indiaLocations: number;
  indiaStated: number;
  facetParameter: string;
  reason: string;
}

/**
 * Check candidate boards, with a real request each.
 *
 * Scoped to the boards actually being worked on, because the check is
 * not free: Workday's throttle is per tenant and has a small budget, so
 * validating all six on every run spent requests against four tenants
 * the run was not going to touch — and then found the two it was going
 * to touch rate-limited. `--all` asks for the whole table deliberately.
 */
async function validate(only?: string[]): Promise<Verdict[]> {
  const http = createHttpClient({
    minIntervalMs: SOURCE_META.workday!.minRequestIntervalMs,
    timeoutMs: 45_000,
  });

  const verdicts: Verdict[] = [];
  const wanted = only?.length
    ? CANDIDATES.filter((c) => only.includes(c.key))
    : CANDIDATES;

  for (const candidate of wanted) {
    const identifier = formatBoardIdentifier(candidate.board);
    const connector = getConnector("workday")!;

    const shape = connector.validateBoard(identifier);
    if (!shape.ok) {
      verdicts.push({ key: candidate.key, company: candidate.company, identifier, ok: false, total: null, truncated: false, indiaLocations: 0, indiaStated: 0, facetParameter: "-", reason: shape.reason ?? "rejected" });
      continue;
    }

    try {
      const page = await http.postJson!<{ total?: number; jobPostings?: unknown[]; facets?: never[] }>(
        `https://${candidate.board.tenant}.${candidate.board.instance}.myworkdayjobs.com/wday/cxs/${candidate.board.tenant}/${candidate.board.site}/jobs`,
        { appliedFacets: {}, limit: 20, offset: 0, searchText: "" },
      );
      const total = typeof page.total === "number" ? page.total : null;
      const returned = Array.isArray(page.jobPostings) ? page.jobPostings.length : 0;
      const india = indiaLocationFacets(page as never);

      verdicts.push({
        key: candidate.key,
        company: candidate.company,
        identifier,
        ok: returned > 0,
        total,
        truncated: (total ?? 0) >= WORKDAY_RESULT_CEILING,
        indiaLocations: india?.ids.length ?? 0,
        indiaStated: india?.stated ?? 0,
        facetParameter: india?.facetParameter ?? "-",
        reason: returned > 0 ? "answered with postings" : "answered with no postings",
      });
    } catch (error) {
      verdicts.push({
        key: candidate.key, company: candidate.company, identifier, ok: false,
        total: null, truncated: false, indiaLocations: 0, indiaStated: 0, facetParameter: "-",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return verdicts;
}

async function ingest(keys: string[], verdicts: Verdict[]) {
  const store = new PrismaIngestionStore(prisma);
  await store.seedRegistry();

  for (const key of keys) {
    const candidate = CANDIDATES.find((c) => c.key === key);
    const verdict = verdicts.find((v) => v.key === key);
    if (!candidate || !verdict) { console.log(`  ${key}: not a candidate`); continue; }
    if (!verdict.ok) { console.log(`  ${key}: not validated — ${verdict.reason}. Refusing to ingest.`); continue; }

    const identifier = formatBoardIdentifier(candidate.board);
    const boards = await store.listBoards("workday");
    if (!boards.some((b) => b.boardIdentifier === identifier)) {
      await store.addBoard({
        sourceId: "workday",
        boardIdentifier: identifier,
        companyName: candidate.company,
        enabled: true,
        lastError: null,
        lastSuccessfulSyncAt: null,
      });
      console.log(`  registered board ${identifier} (${candidate.company})`);
    }

    const sync = await runSync({
      sourceId: "workday",
      store,
      boardIdentifiers: [identifier],
      limitPerBoard: SOURCE_META.workday!.defaultMaxItemsPerRun ?? 200,
      onLog: (level, message) => {
        if (level === "error" || level === "warn") console.log(`    [${level}] ${message}`);
      },
    });

    console.log(
      `  ${candidate.company}: ${sync.status} — ${sync.itemsFetched} fetched, ${sync.itemsCreated} created, ` +
        `${sync.itemsUpdated} updated, ${sync.duplicatesMerged} merged, ${sync.itemsClosed} closed`,
    );
    if (sync.error) console.log(`    error: ${sync.error}`);
  }
}

async function main() {
  const ingestKeys = flag("ingest");
  const requested = ingestKeys
    ? ingestKeys.split(",").map((s) => s.trim()).filter(Boolean)
    : undefined;
  const scope = argv.includes("--all") ? undefined : requested;

  console.log("Workday board validation\n" + "=".repeat(78));
  if (scope) {
    console.log(`Checking ${scope.join(", ")} only. Pass --all for every candidate.\n`);
  }
  const verdicts = await validate(scope);

  console.log(
    "company".padEnd(12) + "board".padEnd(42) + "total".padStart(7) + "  india" + "  status",
  );
  for (const v of verdicts) {
    console.log(
      v.company.padEnd(12) +
        v.identifier.padEnd(42) +
        String(v.total ?? "-").padStart(7) +
        String(v.indiaStated).padStart(7) + "  " + v.facetParameter.slice(0,22).padEnd(24) +
        "  " + (v.ok ? "VALID" : "REJECTED") +
        (v.truncated ? "  [TRUNCATED at ceiling]" : ""),
    );
    if (!v.ok) console.log(`             reason: ${v.reason}`);
  }

  if (requested) {
    console.log("\n" + "=".repeat(78) + "\nControlled ingestion\n" + "=".repeat(78));
    await ingest(requested, verdicts);
  } else {
    console.log("\nValidation only — nothing written. Pass --ingest <keys> to ingest.");
  }

  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
