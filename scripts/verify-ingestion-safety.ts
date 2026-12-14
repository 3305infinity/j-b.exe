/**
 * The lifecycle guards, tested.
 *
 *     npm run verify:safety
 *
 * One question: can a sync that went wrong take live listings off the
 * site? Every case below is a way that has happened or could happen to a
 * real feed, and in each one the correct behaviour is to leave listings
 * open and say so in a warning, because a stale listing costs one reader
 * a wasted click while a false mass closure empties a source from the
 * site and takes a full cycle to undo.
 *
 * Runs offline against the in-memory store and a stubbed fetch, so it is
 * the real pipeline with no database and no network.
 */
import { runSync } from "../src/server/ingestion/pipeline";
import { MemoryIngestionStore } from "../src/server/ingestion/store/memory-store";

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

/** A fetch that answers greenhouse with whatever body it is given. */
function stub(body: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

function job(id: number) {
  return {
    id,
    title: `Engineer ${id}`,
    absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
    content: "<p>A job.</p>",
    location: { name: "Bengaluru, India" },
    metadata: [],
  };
}

async function freshStore(jobCount: number) {
  const store = new MemoryIngestionStore();
  await store.addBoard({
    sourceId: "greenhouse",
    boardIdentifier: "acme",
    enabled: true,
    companyName: "Acme",
  });

  const seed = await runSync({
    sourceId: "greenhouse",
    store,
    now: () => new Date().toISOString(),
    fetchImpl: stub({
      jobs: Array.from({ length: jobCount }, (_, i) => job(i + 1)),
    }),
  });

  return { store, seed };
}

async function main() {
  console.log("Ingestion lifecycle guards\n");

  /* ------------------------------------------------------------------ */
  console.log("A feed that answers 200 with nothing in it");

  {
    const { store, seed } = await freshStore(30);
    check("seeded", seed.itemsCreated === 30, String(seed.itemsCreated));

    // The failure this exists for: an endpoint that was renamed, gated or
    // deprecated and now returns an empty list instead of an error. Every
    // board "succeeds".
    const empty = await runSync({
      sourceId: "greenhouse",
      store,
      now: () => new Date().toISOString(),
      fetchImpl: stub({ jobs: [] }),
    });

    check(
      "an empty-but-successful feed closes nothing",
      empty.itemsClosed === 0,
      `closed=${empty.itemsClosed}`,
    );
    check(
      "it warns rather than passing silently",
      empty.warnings.some((w) => w.includes("zero listings")),
      empty.warnings.join(" | ") || "no warnings",
    );
    check(
      "it is reported as EMPTY, not SUCCESS",
      empty.status === "EMPTY",
      empty.status,
    );
  }

  /* ------------------------------------------------------------------ */
  console.log("\nA feed whose identifiers all changed");

  {
    const { store } = await freshStore(30);

    // Same jobs, renumbered: every stored external id looks gone and every
    // incoming one looks new. The run is a complete success by every
    // signal the pipeline has.
    const renumbered = await runSync({
      sourceId: "greenhouse",
      store,
      now: () => new Date().toISOString(),
      fetchImpl: stub({
        jobs: Array.from({ length: 30 }, (_, i) => job(i + 1001)),
      }),
    });

    check(
      "a wholesale identifier change does not close the catalogue",
      renumbered.itemsClosed === 0,
      `closed=${renumbered.itemsClosed}`,
    );
  }

  /* ------------------------------------------------------------------ */
  console.log("\nA feed that genuinely turns over fast");

  {
    const { store } = await freshStore(30);

    /*
     * Jobicy, in production: 56 of 74 listings absent, 23 new ones. Not a
     * renumbering — a remote-jobs board whose postings really do expire
     * that quickly. An earlier version of the guard refused this, which
     * would have let dead listings accumulate forever.
     *
     * Here: 24 of 30 gone, 4 genuinely new. Lots missing, few arriving.
     */
    const rotated = await runSync({
      sourceId: "greenhouse",
      store,
      now: () => new Date().toISOString(),
      fetchImpl: stub({
        jobs: [
          ...Array.from({ length: 6 }, (_, i) => job(i + 1)),
          ...Array.from({ length: 4 }, (_, i) => job(i + 2001)),
        ],
      }),
    });

    check(
      "heavy but genuine attrition still closes",
      rotated.itemsClosed === 24,
      `closed=${rotated.itemsClosed}, created=${rotated.itemsCreated}`,
    );
  }

  /* ------------------------------------------------------------------ */
  console.log("\nA feed that failed");

  {
    const { store } = await freshStore(30);

    const broken = await runSync({
      sourceId: "greenhouse",
      store,
      now: () => new Date().toISOString(),
      fetchImpl: stub({ error: "upstream exploded" }, 500),
    });

    check(
      "a failed sync closes nothing",
      broken.itemsClosed === 0,
      `closed=${broken.itemsClosed}`,
    );
    check(
      "a failed sync is not reported as successful",
      broken.status === "FAILED" || broken.status === "PARTIAL",
      broken.status,
    );
  }

  /* ------------------------------------------------------------------ */
  console.log("\nAn ordinary departure still closes");

  {
    const { store } = await freshStore(30);

    // Two of thirty gone: a normal week on a real board. The guards must
    // not be so cautious that nothing ever retires.
    const shrunk = await runSync({
      sourceId: "greenhouse",
      store,
      now: () => new Date().toISOString(),
      fetchImpl: stub({
        jobs: Array.from({ length: 28 }, (_, i) => job(i + 1)),
      }),
    });

    check(
      "two listings leaving the feed are closed",
      shrunk.itemsClosed === 2,
      `closed=${shrunk.itemsClosed}`,
    );
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main();
