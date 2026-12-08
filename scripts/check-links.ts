/**
 * Verifies application links in bounded, resumable batches.
 *
 *   npm run links            # one batch of 50
 *   npm run links -- --all   # keep going until nothing is pending
 *
 * Each result is written as it completes, so stopping this at any point
 * keeps everything it already established.
 */
import "dotenv/config";

import { checkLinkBatch, pendingLinkCount } from "../src/server/links/checker";

const BATCH = 50;

async function main() {
  const all = process.argv.includes("--all");

  let pending = await pendingLinkCount();
  console.log(`\n${pending} listing(s) have never had their link checked.\n`);

  if (pending === 0) return;

  let round = 0;
  for (;;) {
    round++;
    const summary = await checkLinkBatch(BATCH);
    if (summary.checked === 0) break;

    console.log(
      `  batch ${round}: ${summary.checked} checked — ` +
        `${summary.ok} ok, ${summary.redirected} redirected, ` +
        `${summary.dead} dead, ${summary.unreachable} unreachable, ` +
        `${summary.blocked} blocked`,
    );

    if (!all) break;

    pending = await pendingLinkCount();
    if (pending === 0) break;
  }

  console.log(`\n${await pendingLinkCount()} still pending.\n`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Link check failed:", error);
    process.exit(1);
  });
