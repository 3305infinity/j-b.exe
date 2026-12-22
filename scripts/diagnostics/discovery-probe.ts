/**
 * What the Detect ATS box would say about a URL, without the browser.
 *
 *     npm run discover:probe
 *     npm run discover:probe -- https://jobs.lever.co/leverdemo
 *
 * Runs the same two steps the admin endpoint runs, in the same order —
 * `assertFetchableUrl`, then `discoverOne` — and prints the classification
 * it produced. With no arguments it runs the six cases the discovery fix
 * was specified against: a real board on each of three ATSs, two
 * third-party opportunity pages, and a URL that is not fetchable at all.
 *
 * Read-only, and deliberately so: it never opens the database and never
 * calls `recordDiscoveredCompany`. Recording is the endpoint's job, and
 * only for a board that answered.
 *
 * It does reach the network. The ATS probes go to the public posting APIs
 * the connectors already use; the opportunity-platform cases are settled
 * from the URL alone and fetch nothing.
 */
import "dotenv/config";

import { BlockedAddressError, assertFetchableUrl } from "../../src/server/net/ip-rules";
import { discoverOne } from "../../src/server/workers/ingestion-worker";
import { SOURCE_BLOCKERS } from "../../src/lib/sources/blockers";
import { SOURCE_META } from "../../src/lib/sources/catalog";

/** The cases the fix was specified against. */
const DEFAULT_CASES = [
  "https://boards.greenhouse.io/vercel",
  "https://jobs.lever.co/leverdemo",
  // Workday's coordinates are tenant, instance and site. Checked live on
  // 2026-12-22: this one answers. `cisco.wd5…/Cisco_Careers` parses just as
  // cleanly and does *not* answer, which is the distinction the probe is
  // there to draw — a URL that looks right is not a board that exists.
  "https://salesforce.wd12.myworkdayjobs.com/External_Career_Site",
  "https://www.hackerearth.com/challenges/competitive/blue-vonder-software-development-engineer-hiring-challenge/",
  "https://unstop.com/competitions/example-competition-123456",
  "not-a-url",
];

async function one(url: string): Promise<void> {
  console.log(`\n${"-".repeat(78)}\n  ${url}`);

  try {
    assertFetchableUrl(url);
  } catch (error) {
    console.log(
      `  REJECTED (400)  ${
        error instanceof BlockedAddressError
          ? error.message
          : `"${url}" is not a public http(s) URL.`
      }`,
    );
    return;
  }

  const started = Date.now();
  let outcome;
  try {
    outcome = await discoverOne(url);
  } catch (error) {
    if (error instanceof BlockedAddressError) {
      console.log(`  REJECTED (400)  ${error.message}`);
      return;
    }
    throw error;
  }
  const ms = Date.now() - started;

  console.log(`  status          ${outcome.status}   (${ms}ms)`);

  switch (outcome.status) {
    case "detected": {
      const d = outcome.detection;
      console.log(`  ats             ${d.sourceId}`);
      console.log(`  board           ${d.boardIdentifier}`);
      console.log(`  confidence      ${(d.confidence * 100).toFixed(0)}%`);
      console.log(
        `  probe           ${
          d.verified === undefined
            ? "not probed"
            : d.verified
              ? `answered, ${d.jobCount ?? 0} posting(s)`
              : "did not answer"
        }`,
      );
      console.log(`  evidence        ${d.evidence}`);
      console.log(
        `  would record    ${d.verified ? "yes — a verified board" : "no"}`,
      );
      break;
    }
    case "opportunity_page": {
      const meta = SOURCE_META[outcome.sourceId];
      const blocker = SOURCE_BLOCKERS[outcome.sourceId];
      console.log(`  platform        ${outcome.label} (${outcome.sourceId})`);
      console.log(`  what            ${outcome.what}`);
      console.log(`  reference       ${outcome.reference ?? "(none in the URL)"}`);
      console.log(
        `  integrated      ${
          meta && meta.kind !== "PLACEHOLDER"
            ? "yes"
            : `no${blocker ? ` — ${blocker.status}` : ""}`
        }`,
      );
      console.log("  would record    no — there is no company board here");
      break;
    }
    case "unsupported_ats":
      console.log(`  ats             ${outcome.ats}`);
      console.log(`  reason          ${outcome.detail}`);
      console.log("  would record    no");
      break;
    case "unreachable":
    case "no_ats":
      console.log(`  reason          ${outcome.detail}`);
      console.log("  would record    no");
      break;
  }
}

async function main() {
  const urls = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const cases = urls.length > 0 ? urls : DEFAULT_CASES;

  console.log("=".repeat(78));
  console.log("DISCOVERY CLASSIFICATION — what /api/admin/discover would answer");
  console.log("=".repeat(78));

  for (const url of cases) await one(url);

  console.log(`\n${"-".repeat(78)}`);
  console.log(`${cases.length} URL(s) classified. Nothing was written.`);
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
