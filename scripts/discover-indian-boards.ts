/**
 * Resolve Indian employers to their own ATS boards.
 *
 *     npx tsx --conditions=react-server scripts/discover-indian-boards.ts
 *     npx tsx --conditions=react-server scripts/discover-indian-boards.ts --register
 *
 * ## Why a seed list of names, and nothing more
 *
 * India's fresher and internship listings are concentrated on aggregators
 * whose terms forbid ingesting them — Freshersworld, Internshala, Naukri,
 * Apna and the rest are all recorded in `SOURCE_BLOCKERS` with the clause
 * that blocks them. Going to the employer directly needs no one's
 * permission, because every ATS below publishes a free public board API.
 *
 * The only thing standing in the way is knowing which companies to look
 * at, and that is a list of names. A company's name is a fact; nobody
 * licenses it. So the seed list is names only, written from general
 * knowledge of who employs engineers in India, and every board token is
 * then resolved first-hand by probing the ATS. No third party's curated
 * company-to-board mapping is copied, and none is needed — see
 * `board-probe.ts` for how the resolution works and why an inexact match
 * is never auto-registered.
 *
 * Dry by default. `--register` is what actually writes boards, and it
 * writes only the exact, verified matches.
 */
import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { probeCompany } from "../src/server/ingestion/discovery/board-probe";
import { createHttpClient } from "../src/server/ingestion/http";

/**
 * Indian employers that hire engineers, written from general knowledge.
 *
 * Deliberately broad — product companies, fintech, commerce, SaaS and
 * services — because the point is coverage of Indian hiring, not of one
 * segment. A name that resolves to no board costs one request and is
 * dropped; being on this list claims nothing about a company.
 */
const COMPANIES = [
  // Product & consumer
  "Flipkart", "Swiggy", "Zomato", "Meesho", "Myntra", "Nykaa", "Lenskart",
  "Urban Company", "Rapido", "ShareChat", "Dream11", "Zepto", "Blinkit",
  "Licious", "BigBasket", "Cult.fit", "Practo", "HealthifyMe", "Unacademy",
  "PhysicsWallah", "Vedantu", "upGrad", "Eruditus", "Scaler",
  // Fintech
  "Razorpay", "Zerodha", "Groww", "CRED", "PhonePe", "Paytm", "Pine Labs",
  "Juspay", "Zeta", "Setu", "Perfios", "Signzy", "Jupiter", "Slice",
  "KreditBee", "Navi", "Acko", "Digit Insurance", "InCred", "Rupeek",
  // SaaS & developer tools
  "Zoho", "Freshworks", "Postman", "BrowserStack", "Chargebee", "Hasura",
  "Darwinbox", "Innovaccer", "Whatfix", "MoEngage", "CleverTap", "WebEngage",
  "Netcore", "Gupshup", "Exotel", "Uniphore", "Observe.AI", "Qure.ai",
  "Sprinklr", "Icertis", "Druva", "Mindtickle", "LeadSquared", "Kissflow",
  "Zluri", "Atlan", "Rocketlane", "Plivo", "Hippo Video", "Wingify",
  // Logistics, commerce infrastructure & B2B
  "Delhivery", "Shiprocket", "Porter", "Zetwerk", "Moglix", "OfBusiness",
  "Udaan", "Infra.Market", "Ninjacart", "ElasticRun",
  // Engineering-heavy services and GCCs that post on public ATSs
  "Thoughtworks", "Tiger Analytics", "Fractal Analytics", "Mu Sigma",
  "Quantiphi", "Tredence", "LatentView Analytics", "Sigmoid",
  // Global companies with large India engineering centres
  "Atlassian", "Stripe", "Twilio", "GitLab", "HashiCorp", "Confluent",
  "Databricks", "Snowflake", "MongoDB", "Elastic", "Grafana Labs",
  "DigitalOcean", "Cloudflare", "Canva", "Figma", "Notion", "Airbnb",
  "Uber", "Salesforce", "ServiceNow", "Workato", "Harness", "Rubrik",
  "Nutanix", "Zscaler", "Palo Alto Networks", "Arista Networks",
];

const register = process.argv.includes("--register");

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

async function main() {
  // Polite by default: one request at a time, spaced. These are other
  // people's APIs and nothing here is urgent.
  const http = createHttpClient({ minIntervalMs: 400, timeoutMs: 15_000 });

  const accepted: { company: string; sourceId: string; board: string; jobs: number }[] = [];
  const review: { company: string; sourceId: string; board: string; jobs: number }[] = [];
  let probes = 0;

  for (const company of COMPANIES) {
    let outcome;
    try {
      outcome = await probeCompany(company, http);
    } catch (error) {
      console.log(`  ?? ${company}: probe error — ${String(error).slice(0, 80)}`);
      continue;
    }
    probes += outcome.attempted;

    if (outcome.accepted) {
      const a = outcome.accepted;
      accepted.push({ company, sourceId: a.sourceId, board: a.boardIdentifier, jobs: a.jobCount });
      console.log(`  OK  ${company} -> ${a.sourceId}/${a.boardIdentifier} (${a.jobCount} postings)`);
    } else if (outcome.review.length) {
      for (const r of outcome.review) {
        review.push({ company, sourceId: r.sourceId, board: r.boardIdentifier, jobs: r.jobCount });
      }
      console.log(
        `  ??  ${company} -> ${outcome.review.map((r) => `${r.sourceId}/${r.boardIdentifier}`).join(", ")} (needs review)`,
      );
    }
  }

  console.log(
    `\n${COMPANIES.length} companies, ${probes} probes: ${accepted.length} resolved, ${review.length} need review`,
  );

  if (!register) {
    console.log("\nDry run. Pass --register to create boards for the resolved companies.");
    return;
  }

  let created = 0;
  let existing = 0;
  for (const a of accepted) {
    const already = await prisma.sourceBoard.findFirst({
      where: { sourceId: a.sourceId, boardIdentifier: a.board },
      select: { id: true },
    });
    if (already) {
      existing++;
      continue;
    }
    /*
     * No company name is written here. SourceBoard has no label, and the
     * employer name on each listing comes from the ATS itself during
     * ingestion — which is the name that should win, since it is the one
     * the company publishes rather than the one in this seed list.
     */
    await prisma.sourceBoard.create({
      data: {
        sourceId: a.sourceId,
        boardIdentifier: a.board,
        enabled: true,
      },
    });
    created++;
  }
  console.log(`\nRegistered ${created} new board(s); ${existing} already present.`);
}

void main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect().then(() => process.exit()));
