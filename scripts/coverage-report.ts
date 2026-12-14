/**
 * What the catalogue actually contains, and where it came from.
 *
 *     npm run coverage
 *
 * The report this replaces was a list of registered connectors, which is
 * a list of intentions. This counts rows.
 *
 * Three rules it follows, because each one is a way these numbers are
 * usually wrong:
 *
 *   * A source link is not an opportunity. Two sources describing one job
 *     are one row, and the per-source figures below say separately how
 *     many listings a source *touched* and how many exist *only* because
 *     of it. Adding up the first column double-counts; the second is the
 *     one that answers "what would we lose without this source".
 *
 *   * A registered connector is not a working integration. Health comes
 *     from the last run, not from the registry, and a source with rows but
 *     no recent successful run is reported as stale rather than healthy —
 *     rows persist long after a feed breaks.
 *
 *   * Nothing is inferred. A listing with no stated deadline is counted as
 *     "not stated", never as "no deadline", and remote is never read as
 *     open to India.
 */
import "dotenv/config";

import { getPrisma } from "../src/server/db";
import { SOURCE_CATALOG } from "../src/lib/sources/catalog";

const VISIBLE = ["NEW", "ACTIVE", "REOPENED"] as const;

/** Stale after this long without a successful run. */
const STALE_HOURS = 48;

function pad(value: string | number, width: number, right = false) {
  const text = String(value);
  return right ? text.padStart(width) : text.padEnd(width);
}

function pct(part: number, whole: number) {
  return whole === 0 ? "—" : `${((part / whole) * 100).toFixed(1)}%`;
}

async function main() {
  const db = getPrisma();
  const live = { lifecycle: { in: VISIBLE as never }, publication: "PUBLISHED" as never };

  /* ------------------------------- totals ------------------------------ */

  const [total, everything, expired, closed] = await Promise.all([
    db.opportunity.count({ where: live }),
    db.opportunity.count(),
    db.opportunity.count({ where: { lifecycle: "EXPIRED" } }),
    db.opportunity.count({ where: { lifecycle: "CLOSED" } }),
  ]);

  console.log("\n=== J*B Finder coverage ===\n");
  console.log(`Unique active opportunities   ${total}`);
  console.log(`  rows in the table           ${everything} (incl. ${closed} closed, ${expired} expired)`);

  /* ----------------------------- categories ---------------------------- */

  const byType = await db.opportunity.groupBy({
    by: ["type"],
    where: live,
    _count: true,
  });

  const typeCount = new Map(byType.map((r) => [r.type as string, r._count]));
  const get = (...types: string[]) =>
    types.reduce((sum, t) => sum + (typeCount.get(t) ?? 0), 0);

  const CATEGORIES: [string, string[]][] = [
    ["Jobs (full/part time)", ["FULL_TIME", "PART_TIME"]],
    ["Internships", ["INTERNSHIP"]],
    ["Hackathons & buildathons", ["HACKATHON", "BUILDATHON"]],
    ["Competitions", ["COMPETITION"]],
    ["Scholarships", ["SCHOLARSHIP"]],
    ["Fellowships", ["FELLOWSHIP"]],
    ["Research", ["RESEARCH"]],
    ["Programmes", ["PROGRAM"]],
  ];

  console.log("\n--- By category ---\n");
  for (const [label, types] of CATEGORIES) {
    const count = get(...types);
    const bar = "█".repeat(Math.min(40, Math.round((count / Math.max(total, 1)) * 120)));
    console.log(
      `${pad(label, 28)}${pad(count, 7, true)}  ${pad(pct(count, total), 7, true)}  ${bar}`,
    );
  }

  /* ------------------------------- India ------------------------------- */

  /*
   * The same predicates the site filters on, so a number here means what
   * a user sees. `country` stores the resolved name — "India", not "IN" —
   * and reading it as a code silently reported zero for a column with 860
   * matching rows.
   *
   * `remote-india` requires remote **and** a stated mention of India.
   * Remote alone is not evidence an employer will hire from India.
   */
  const [indiaBased, remoteAll, remoteIndia] = await Promise.all([
    db.opportunity.count({ where: { ...live, country: "India" } }),
    db.opportunity.count({ where: { ...live, mode: "REMOTE" } }),
    db.opportunity.count({
      where: {
        ...live,
        mode: "REMOTE",
        OR: [
          { country: "India" },
          { location: { contains: "india", mode: "insensitive" } },
        ],
      },
    }),
  ]);

  console.log("\n--- India ---\n");
  console.log(`India-based                   ${pad(indiaBased, 7, true)}  ${pct(indiaBased, total)}`);
  console.log(`Remote, stated open to India  ${pad(remoteIndia, 7, true)}  ${pct(remoteIndia, total)}`);
  console.log(`Remote, India not stated      ${pad(remoteAll - remoteIndia, 7, true)}  (eligibility unknown, not assumed)`);

  /* ------------------------------ sources ------------------------------ */

  const sources = await db.source.findMany({
    select: {
      id: true,
      enabled: true,
      lastSuccessfulSyncAt: true,
      consecutiveFailures: true,
      lastError: true,
    },
    orderBy: { id: "asc" },
  });

  console.log("\n--- Sources ---\n");
  console.log(
    `${pad("source", 20)}${pad("touched", 9, true)}${pad("sole", 7, true)}${pad("boards", 8, true)}  ${pad("last success", 18)}status`,
  );

  const now = Date.now();
  const rows: {
    id: string;
    touched: number;
    sole: number;
    boards: number;
    status: string;
  }[] = [];

  for (const source of sources) {
    // Listings this source contributed a reference to, still live.
    const touched = await db.opportunity.count({
      where: { ...live, sources: { some: { sourceId: source.id, disappearedAt: null } } },
    });

    /*
     * Listings that exist only because of this source. The expensive
     * question and the only one that answers "what would we lose".
     */
    const sole = await db.opportunity.count({
      where: {
        ...live,
        sources: { some: { sourceId: source.id, disappearedAt: null } },
        NOT: {
          sources: {
            some: { sourceId: { not: source.id }, disappearedAt: null },
          },
        },
      },
    });

    const boards = await db.sourceBoard.count({
      where: { sourceId: source.id, enabled: true },
    });

    const last = source.lastSuccessfulSyncAt;
    const hours = last ? (now - last.getTime()) / 3_600_000 : Infinity;

    const status = !source.enabled
      ? "disabled"
      : !last
        ? "NEVER SYNCED"
        : hours > STALE_HOURS
          ? `STALE ${Math.round(hours)}h`
          : source.consecutiveFailures > 0
            ? `failing x${source.consecutiveFailures}`
            : "ok";

    rows.push({ id: source.id, touched, sole, boards, status });

    console.log(
      `${pad(source.id, 20)}${pad(touched, 9, true)}${pad(sole, 7, true)}${pad(boards, 8, true)}  ` +
        `${pad(last ? last.toISOString().slice(0, 16).replace("T", " ") : "never", 18)}${status}`,
    );
  }

  const touchedSum = rows.reduce((s, r) => s + r.touched, 0);
  console.log(
    `\n${pad("", 20)}${pad(touchedSum, 9, true)}${pad(rows.reduce((s, r) => s + r.sole, 0), 7, true)}` +
      `${pad(rows.reduce((s, r) => s + r.boards, 0), 8, true)}`,
  );
  console.log(
    `\nThe "touched" column sums to ${touchedSum}, above the ${total} unique listings:\n` +
      `that difference is overlap between sources, not missing rows.`,
  );

  /* -------------------------- registered but idle ---------------------- */

  const registered = SOURCE_CATALOG.map((s) => s.id);
  const inDatabase = new Set(sources.map((s) => s.id));
  const neverRegistered = registered.filter((id) => !inDatabase.has(id));
  const zeroListings = rows.filter((r) => r.touched === 0).map((r) => r.id);

  console.log("\n--- Gaps ---\n");
  console.log(
    `In the catalog but not in the database (${neverRegistered.length}):\n  ${
      neverRegistered.join(", ") || "none"
    }`,
  );
  console.log(
    `\nRegistered but contributing nothing (${zeroListings.length}):\n  ${
      zeroListings.join(", ") || "none"
    }`,
  );

  /* ------------------------------- quality ----------------------------- */

  const [withDeadline, withPosted, withLocation, withSkills, deadLinks, uncheckedLinks] =
    await Promise.all([
      db.opportunity.count({ where: { ...live, deadline: { not: null } } }),
      db.opportunity.count({ where: { ...live, postedAt: { not: null } } }),
      db.opportunity.count({ where: { ...live, location: { not: null } } }),
      db.opportunity.count({ where: { ...live, NOT: { skills: { isEmpty: true } } } }),
      db.opportunity.count({ where: { ...live, linkStatus: "DEAD" as never } }),
      db.opportunity.count({ where: { ...live, linkStatus: "PENDING" as never } }),
    ]);

  console.log("\n--- Field coverage (stated, not inferred) ---\n");
  for (const [label, count] of [
    ["Deadline stated", withDeadline],
    ["Posting date stated", withPosted],
    ["Location stated", withLocation],
    ["Skills extracted", withSkills],
  ] as const) {
    console.log(`${pad(label, 28)}${pad(count, 7, true)}  ${pct(count, total)}`);
  }

  console.log("\n--- Links ---\n");
  console.log(`${pad("Known dead", 28)}${pad(deadLinks, 7, true)}  ${pct(deadLinks, total)}`);
  console.log(`${pad("Never checked", 28)}${pad(uncheckedLinks, 7, true)}  ${pct(uncheckedLinks, total)}`);

  await db.$disconnect();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
