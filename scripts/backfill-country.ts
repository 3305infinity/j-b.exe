import "dotenv/config";

import { resolveCountry } from "../src/server/ingestion/country";
import { getPrisma } from "../src/server/db";

/**
 * Repairs the `country` column for listings ingested before it was parsed.
 *
 * Two distinct problems, both of which broke the India filter:
 *
 *  1. **Null countries.** Most ATS feeds have no country field; they state
 *     it inside the location ("Bengaluru, India"). It was there all along,
 *     just never read out.
 *
 *  2. **Raw ISO codes.** Some feeds do send a country, as "in" or "IN"
 *     rather than "India". Those split one country across several buckets:
 *     the facet showed `India: 172`, `in: 285` and `IN: 266` — the same
 *     country counted three ways, and a filter that found a quarter of
 *     what it should.
 *
 * Only writes where the resolver is confident. A row it cannot resolve
 * keeps its null, which is the honest value.
 *
 *   npm run backfill:country
 *   npm run backfill:country -- --dry-run
 */
async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const db = getPrisma();

  const rows = await db.opportunity.findMany({
    where: {
      OR: [
        { country: null, location: { not: null } },
        { country: { not: null } },
      ],
    },
    select: { id: true, location: true, country: true },
  });

  console.log(`\n${rows.length} listing(s) to check.\n`);

  const counts = new Map<string, number>();
  let fromLocation = 0;
  let canonicalised = 0;

  for (const row of rows) {
    const country = resolveCountry(row.location, row.country);

    // No change needed, or nothing resolvable.
    if (!country || country === row.country) continue;

    if (row.country) canonicalised++;
    else fromLocation++;

    counts.set(country, (counts.get(country) ?? 0) + 1);

    if (!dryRun) {
      await db.opportunity.update({
        where: { id: row.id },
        data: { country },
      });
    }
  }

  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  for (const [country, n] of top) {
    console.log(`  ${country.padEnd(22)} ${n}`);
  }

  console.log(
    `\n${fromLocation} read out of the location, ` +
      `${canonicalised} ISO code normalised to a country name.`,
  );
  if (dryRun) console.log("--dry-run: nothing written.\n");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Backfill failed:", error);
    process.exit(1);
  });
