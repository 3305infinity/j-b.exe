/**
 * Live dry-run of the two Markdown-table lists.
 *
 *     npm run github-markdown-pilot
 *
 * Reads the real files over the real HTTP client, runs the real parser,
 * and prints what would be ingested. Writes nothing. This is the
 * before-you-commit look that the brief's Phase 4 asks for, kept
 * separate from `github-pilot` because these two sources are parsed from
 * a rendered table and therefore need their row counts eyeballed, not
 * just their totals.
 */
import "dotenv/config";

import {
  MARKDOWN_FEEDS,
  markdownRawUrl,
  parseFiles,
  parseTables,
} from "../src/server/ingestion/connectors/github-lists";
import { createHttpClient } from "../src/server/ingestion/http";

async function main() {
  const http = createHttpClient({ minIntervalMs: 2000, timeoutMs: 60_000 });

  for (const [id, feed] of Object.entries(MARKDOWN_FEEDS)) {
    console.log("=".repeat(74));
    console.log(`${id} — ${feed.repo}`);
    console.log("=".repeat(74));

    const files: { path: string; markdown: string; employmentType: string }[] =
      [];

    for (const entry of feed.paths) {
      const markdown = await http.getText(markdownRawUrl(feed, entry.path));
      const table = parseTables(markdown, feed);
      console.log(
        `  ${entry.path} [${entry.employmentType}]: ${markdown.length} bytes, ` +
          `${table.headersFound} table header(s), ` +
          `${table.rows.length} data row(s), ${table.skipped} unusable`,
      );
      files.push({
        path: entry.path,
        markdown,
        employmentType: entry.employmentType,
      });
    }

    try {
      const result = parseFiles(files, feed, Number.MAX_SAFE_INTEGER);
      console.log(`\n  KEPT (rows stating an Indian location): ${result.jobs.length}`);
      for (const warning of result.warnings) console.log(`    note: ${warning}`);

      console.log("\n  sample:");
      for (const job of result.jobs.slice(0, 5)) {
        console.log(
          `    • ${job.companyName} — ${job.title}  [${job.location ?? "no location"}]`,
        );
        console.log(`      apply: ${job.applicationUrl}`);
        console.log(`      id:    ${job.externalId}`);
      }

      const hosts = new Map<string, number>();
      for (const job of result.jobs) {
        const host = new URL(job.applicationUrl).hostname;
        hosts.set(host, (hosts.get(host) ?? 0) + 1);
      }
      console.log("\n  apply-link hosts:");
      for (const [host, n] of [...hosts].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
        console.log(`    ${String(n).padStart(4)}  ${host}`);
      }
    } catch (error) {
      console.log(
        `\n  PARSE FAILED: ${error instanceof Error ? error.message : error}`,
      );
    }
    console.log();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
