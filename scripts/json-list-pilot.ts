/**
 * Live dry-run of the two JSON lists.
 *
 *     npm run json-list-pilot
 *
 * Reads the real data files over the real HTTP client, runs the real
 * reader, and prints what would be ingested. Writes nothing.
 */
import "dotenv/config";

import {
  JSON_FEEDS,
  jsonRawUrl,
  parseRecords,
} from "../src/server/ingestion/connectors/github-lists";
import { createHttpClient } from "../src/server/ingestion/http";

async function main() {
  const http = createHttpClient({ minIntervalMs: 2000, timeoutMs: 60_000 });

  for (const [id, feed] of Object.entries(JSON_FEEDS)) {
    console.log("=".repeat(74));
    console.log(`${id} — ${feed.repo}/${feed.path}`);
    console.log("=".repeat(74));

    const body = await http.getText(jsonRawUrl(feed));
    console.log(`  ${body.length} bytes`);

    try {
      const result = parseRecords(body, feed, Number.MAX_SAFE_INTEGER);
      console.log(`\n  KEPT (India-relevant, open): ${result.jobs.length}`);
      for (const w of result.warnings) console.log(`    note: ${w}`);

      const dated = result.jobs.filter((j) => j.postedAt);
      console.log(`\n  with a stated postedAt: ${dated.length}/${result.jobs.length}`);

      console.log("\n  sample:");
      for (const job of result.jobs.slice(0, 4)) {
        console.log(`    • ${job.companyName} — ${job.title}  [${job.location || "no location"}]  (${job.employmentType})`);
        console.log(`      apply: ${job.applicationUrl}`);
        console.log(`      id:    ${job.externalId}`);
        console.log(`      posted:${job.postedAt ?? "not stated"}`);
      }

      const hosts = new Map<string, number>();
      for (const job of result.jobs) {
        const h = new URL(job.applicationUrl!).hostname;
        hosts.set(h, (hosts.get(h) ?? 0) + 1);
      }
      console.log("\n  apply-link hosts:");
      for (const [h, n] of [...hosts].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
        console.log(`    ${String(n).padStart(4)}  ${h}`);
      }

      const own = [...hosts.keys()].filter((h) =>
        /fresherflow|dreamwork|nextknock|tivrin|vansh/i.test(h),
      );
      console.log(`  links pointing back at a list's own domain: ${own.length === 0 ? "none" : own.join(", ")}`);
    } catch (error) {
      console.log(`\n  READ FAILED: ${error instanceof Error ? error.message : error}`);
    }
    console.log();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
