import { SOURCE_CATALOG } from "@/lib/sources/catalog";
import { ashbyConnector } from "@/server/ingestion/connectors/ashby";
import { codeforcesConnector } from "@/server/ingestion/connectors/codeforces";
import { devfolioConnector } from "@/server/ingestion/connectors/devfolio";
import { devpostConnector } from "@/server/ingestion/connectors/devpost";
import { mlhConnector } from "@/server/ingestion/connectors/mlh";
import { arbeitnowConnector } from "@/server/ingestion/connectors/arbeitnow";
import { careersConnector } from "@/server/ingestion/connectors/careers";
import { hnHiringConnector } from "@/server/ingestion/connectors/hnhiring";
import { jobicyConnector } from "@/server/ingestion/connectors/jobicy";
import { kaggleConnector } from "@/server/ingestion/connectors/kaggle";
import { remotiveConnector } from "@/server/ingestion/connectors/remotive";
import { topcoderConnector } from "@/server/ingestion/connectors/topcoder";
import { greenhouseConnector } from "@/server/ingestion/connectors/greenhouse";
import { leverConnector } from "@/server/ingestion/connectors/lever";
import { fssaiConnector } from "@/server/ingestion/connectors/fssai";
import {
  simplifyInternshipsConnector,
  simplifyNewGradConnector,
} from "@/server/ingestion/connectors/github-jobs";
import {
  dreamworkConnector,
  fresherFlowConnector,
  lampziConnector,
  speedyApplyConnector,
} from "@/server/ingestion/connectors/github-lists";
import { hackClubConnector } from "@/server/ingestion/connectors/hackclub";
import { nspConnector } from "@/server/ingestion/connectors/nsp";
import { remoteOkConnector } from "@/server/ingestion/connectors/remoteok";
import { placeholderConnectors } from "@/server/ingestion/connectors/placeholder";
import { recruiteeConnector } from "@/server/ingestion/connectors/recruitee";
import { smartRecruitersConnector } from "@/server/ingestion/connectors/smartrecruiters";
import { workableConnector } from "@/server/ingestion/connectors/workable";
import { workdayConnector } from "@/server/ingestion/connectors/workday";
import { redditDiscoveryConnector } from "@/server/ingestion/discovery/reddit";
import { serpApiDiscoveryConnector } from "@/server/ingestion/discovery/serpapi";
import type { JobConnector } from "@/server/ingestion/types";

/**
 * Every connector the engine knows about.
 *
 * Implemented sources are listed explicitly; everything else in the catalog
 * gets a placeholder that fails loudly with its access requirement. That way
 * the registry always covers the full catalog, and adding a source to the
 * catalog without implementing it can never silently do nothing.
 */
const IMPLEMENTED: JobConnector[] = [
  greenhouseConnector,
  // The first non-job connectors. Hackathons, buildathons and competitions
  // were all at zero: the six ATS connectors are job boards and cannot
  // structurally carry them.
  devpostConnector,
  mlhConnector,
  devfolioConnector,
  // Competitive programming, which the hackathon platforms do not carry:
  // COMPETITION was at zero while HACKATHON had 73.
  codeforcesConnector,
  // Paid challenges, open worldwide. Adds few listings — Topcoder is a
  // smaller platform than it was — but they are of a kind nothing else
  // here carries.
  topcoderConnector,
  // Data-science competitions. Runs only on the operator's own free API
  // token, so it stays `configuration-required` rather than live until
  // KAGGLE_USERNAME and KAGGLE_KEY are set.
  kaggleConnector,
  // Government of India scholarship schemes. SCHOLARSHIP was at zero and
  // no employment board can structurally carry one.
  nspConnector,
  // FSSAI's own quarterly internship intake. This is the employer
  // publishing its vacancy, not an aggregator carrying it second-hand.
  fssaiConnector,
  // Student hackathons from an independent directory — it reaches
  // small student-run events that MLH does not list.
  hackClubConnector,
  // Remote-first jobs, which the company-by-company ATS boards reach only
  // by accident.
  remoteOkConnector,
  remotiveConnector,
  // Community-curated lists published as JSON in public repositories.
  // They reach early-career roles at companies whose boards we do read,
  // and many whose boards we do not — and because every entry links to
  // the employer's own posting, the existing URL dedupe folds the
  // overlap together instead of doubling it.
  simplifyInternshipsConnector,
  simplifyNewGradConnector,
  // The same idea where the list publishes no JSON. Added for India
  // coverage specifically: the two Simplify lists carry 8,201 open
  // listings and one that names India, while these two carry roughly 286
  // India rows between them. Only those rows are taken.
  speedyApplyConnector,
  lampziConnector,
  fresherFlowConnector,
  dreamworkConnector,
  jobicyConnector,
  arbeitnowConnector,
  hnHiringConnector,
  leverConnector,
  ashbyConnector,
  workableConnector,
  workdayConnector,
  recruiteeConnector,
  smartRecruitersConnector,
  // Employers who run hiring on their own site rather than an ATS. One
  // board per company, each with its own approved access policy — the
  // 21 of 28 companies the Gate 3 ATS prober could not resolve.
  careersConnector,
  serpApiDiscoveryConnector,
  redditDiscoveryConnector,
];

const BY_ID = new Map<string, JobConnector>();

for (const connector of [...IMPLEMENTED, ...placeholderConnectors]) {
  // Implemented connectors win over the placeholder for the same id.
  if (!BY_ID.has(connector.meta.id)) BY_ID.set(connector.meta.id, connector);
}

/** Fails at module load if the catalog and registry ever drift apart. */
const missing = SOURCE_CATALOG.filter((s) => !BY_ID.has(s.id));
if (missing.length > 0) {
  throw new Error(
    `Source catalog entries with no connector: ${missing
      .map((s) => s.id)
      .join(", ")}`,
  );
}

export const CONNECTORS: JobConnector[] = SOURCE_CATALOG.map(
  (s) => BY_ID.get(s.id)!,
);

export function getConnector(sourceId: string): JobConnector | undefined {
  return BY_ID.get(sourceId);
}

export function requireConnector(sourceId: string): JobConnector {
  const connector = BY_ID.get(sourceId);
  if (!connector) throw new Error(`Unknown source: ${sourceId}`);
  return connector;
}

/** Connectors that can actually fetch listings right now. */
export function runnableConnectors(): JobConnector[] {
  return CONNECTORS.filter((c) => c.meta.kind !== "PLACEHOLDER");
}

/** Connectors that pull job listings, excluding discovery-only sources. */
export function listingConnectors(): JobConnector[] {
  return runnableConnectors().filter((c) => c.meta.group === "ats");
}
