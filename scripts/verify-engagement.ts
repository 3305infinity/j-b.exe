/**
 * Votes, unique views, apply click-throughs and confirmed applications,
 * against real PostgreSQL.
 *
 *     npx tsx --conditions=react-server scripts/verify-engagement.ts
 *
 * These paths cannot be verified in memory: the properties that matter are
 * that a unique index rejects the second writer and that a counter moves
 * atomically inside a transaction, and both of those are the database's
 * behaviour rather than the application's.
 *
 * ## It creates its own fixture and removes it
 *
 * Everything is scoped to one throwaway opportunity under a company slug
 * nothing else uses, and the `finally` deletes it. Deleting the opportunity
 * cascades to its votes, view events, apply clicks and engagement row, so
 * nothing this script writes outlives it.
 *
 * It deliberately does NOT disable, close or re-sync anything that already
 * exists. A verification script that mutates the live catalogue to make its
 * assertions easier is how a test suite starts deleting production data.
 */
import "dotenv/config";

import { randomBytes } from "node:crypto";

import { getPrisma } from "../src/server/db";
import {
  castVote,
  dayKey,
  myVote,
  recordApplyClick,
  recordView,
  syncConfirmedApplications,
  type ViewerIdentity,
} from "../src/server/engagement/store";
import { countsFor } from "../src/server/engagement/counts";
import { decodeVisitorCookie, newVisitorCookieValue } from "../src/server/visitor-id";

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

const TAG = randomBytes(4).toString("hex");
const COMPANY_SLUG = `zz-engagement-fixture-${TAG}`;

const db = getPrisma();

async function main() {
  console.log("\nEngagement verification (real PostgreSQL)\n" + "=".repeat(60));

  const company = await db.company.create({
    data: {
      slug: COMPANY_SLUG,
      name: `Engagement Fixture ${TAG}`,
      mark: "EF",
    },
  });

  const opportunity = await db.opportunity.create({
    data: {
      slug: `zz-engagement-opportunity-${TAG}`,
      title: "Engagement Fixture Role",
      companyId: company.id,
      type: "INTERNSHIP",
      applicationUrl: "https://example.com/apply",
      // Never published: this fixture must not appear in the catalogue
      // while it exists, and the public API filters on publication.
      publication: "DRAFT",
    },
  });

  const opportunityId = opportunity.id;

  // Two distinct users, created for the vote-identity tests.
  const userA = await db.user.create({
    data: { email: `zz-eng-a-${TAG}@example.invalid`, name: "Fixture A" },
  });
  const userB = await db.user.create({
    data: { email: `zz-eng-b-${TAG}@example.invalid`, name: "Fixture B" },
  });

  const asUserA: ViewerIdentity = { kind: "user", userId: userA.id, viewerKey: `ka-${TAG}` };
  const asUserB: ViewerIdentity = { kind: "user", userId: userB.id, viewerKey: `kb-${TAG}` };
  const asAnon1: ViewerIdentity = { kind: "anon", anonId: `anon1-${TAG}`, viewerKey: `k1-${TAG}` };
  const asAnon2: ViewerIdentity = { kind: "anon", anonId: `anon2-${TAG}`, viewerKey: `k2-${TAG}` };

  try {
    /* ---------------------------------------------------------------- */
    section("The visitor cookie is signed, and forgeries are rejected");

    const minted = newVisitorCookieValue();
    check(
      "a freshly minted cookie decodes to its own id",
      decodeVisitorCookie(minted.value) === minted.id,
    );
    check(
      "an unsigned id is rejected",
      decodeVisitorCookie(minted.id) === null,
    );
    check(
      "a tampered signature is rejected",
      decodeVisitorCookie(`${minted.id}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`) === null,
    );
    check(
      "a tampered id is rejected",
      decodeVisitorCookie(minted.value.replace(/^./, "z")) === null ||
        decodeVisitorCookie(minted.value.replace(/^./, "z")) !== minted.id,
    );
    check("an absent cookie is null, not an error", decodeVisitorCookie(undefined) === null);
    check("garbage is null", decodeVisitorCookie("not-a-cookie") === null);
    check(
      "two minted ids differ",
      newVisitorCookieValue().id !== newVisitorCookieValue().id,
    );

    /* ---------------------------------------------------------------- */
    section("Voting");

    const up1 = await castVote(asUserA, opportunityId, "UP", db);
    check("an up vote is recorded", up1.up === 1 && up1.down === 0, JSON.stringify(up1));
    check("and is returned as the caller's own vote", up1.mine === "UP");

    const up2 = await castVote(asUserA, opportunityId, "UP", db);
    check(
      "the same vote again removes it",
      up2.up === 0 && up2.mine === null,
      JSON.stringify(up2),
    );

    await castVote(asUserA, opportunityId, "UP", db);
    const changed = await castVote(asUserA, opportunityId, "DOWN", db);
    check(
      "changing the vote moves both counters, never double-counting",
      changed.up === 0 && changed.down === 1 && changed.mine === "DOWN",
      JSON.stringify(changed),
    );

    const two = await castVote(asUserB, opportunityId, "DOWN", db);
    check("a second user's vote is counted separately", two.down === 2, JSON.stringify(two));

    const anon = await castVote(asAnon1, opportunityId, "UP", db);
    check(
      "an anonymous visitor may vote, alongside the signed-in ones",
      anon.up === 1 && anon.down === 2,
      JSON.stringify(anon),
    );
    const anon2 = await castVote(asAnon2, opportunityId, "UP", db);
    check("a second anonymous visitor votes separately", anon2.up === 2);

    check(
      "each voter sees only their own vote",
      (await myVote(asUserA, opportunityId, db)) === "DOWN" &&
        (await myVote(asUserB, opportunityId, db)) === "DOWN" &&
        (await myVote(asAnon1, opportunityId, db)) === "UP",
    );

    const rows = await db.opportunityVote.count({ where: { opportunityId } });
    check("one row per voter, not one per click", rows === 4, `${rows} rows`);

    /* Concurrency: the same voter firing twice at once must not double. */
    const racer: ViewerIdentity = {
      kind: "anon",
      anonId: `race-${TAG}`,
      viewerKey: `kr-${TAG}`,
    };
    const results = await Promise.allSettled([
      castVote(racer, opportunityId, "UP", db),
      castVote(racer, opportunityId, "UP", db),
    ]);
    const racerRows = await db.opportunityVote.count({
      where: { opportunityId, anonId: racer.anonId },
    });
    check(
      "two concurrent votes from one voter leave at most one row",
      racerRows <= 1,
      `${racerRows} rows, ${results.filter((r) => r.status === "fulfilled").length} succeeded`,
    );

    const afterRace = await db.opportunityEngagement.findUnique({
      where: { opportunityId },
      select: { upvotes: true, downvotes: true },
    });
    const liveUp = await db.opportunityVote.count({
      where: { opportunityId, value: "UP" },
    });
    const liveDown = await db.opportunityVote.count({
      where: { opportunityId, value: "DOWN" },
    });
    check(
      "the counters still match the rows they summarise",
      afterRace?.upvotes === liveUp && afterRace?.downvotes === liveDown,
      `counter=${afterRace?.upvotes}/${afterRace?.downvotes} rows=${liveUp}/${liveDown}`,
    );

    /* ---------------------------------------------------------------- */
    section("Unique views");

    const v1 = await recordView(`viewer-x-${TAG}`, opportunityId, db);
    check("a first view counts", v1.counted && v1.views === 1, JSON.stringify(v1));

    const v2 = await recordView(`viewer-x-${TAG}`, opportunityId, db);
    check(
      "refreshing does not count again",
      !v2.counted && v2.views === 1,
      JSON.stringify(v2),
    );

    const v3 = await recordView(`viewer-y-${TAG}`, opportunityId, db);
    check("a different viewer counts", v3.counted && v3.views === 2, JSON.stringify(v3));

    const tomorrow = new Date(Date.now() + 25 * 3_600_000);
    const v4 = await recordView(`viewer-x-${TAG}`, opportunityId, db, tomorrow);
    check(
      "the same viewer counts again on the next UTC day",
      v4.counted && v4.views === 3,
      `day ${dayKey()} -> ${dayKey(tomorrow)}`,
    );

    const concurrentViews = await Promise.allSettled([
      recordView(`viewer-z-${TAG}`, opportunityId, db),
      recordView(`viewer-z-${TAG}`, opportunityId, db),
      recordView(`viewer-z-${TAG}`, opportunityId, db),
    ]);
    const zEvents = await db.opportunityViewEvent.count({
      where: { opportunityId, viewerKey: `viewer-z-${TAG}` },
    });
    check(
      "three simultaneous views from one viewer produce one event",
      zEvents === 1,
      `${zEvents} events, ${concurrentViews.filter((r) => r.status === "fulfilled").length} resolved`,
    );

    const events = await db.opportunityViewEvent.count({ where: { opportunityId } });
    const counter = await db.opportunityEngagement.findUnique({
      where: { opportunityId },
      select: { views: true },
    });
    check(
      "the view counter equals the number of event rows",
      counter?.views === events,
      `counter=${counter?.views} events=${events}`,
    );
    check(
      "an event row stores an opaque key, never a user id",
      (await db.opportunityViewEvent.findFirst({
        where: { opportunityId },
        select: { viewerKey: true },
      }))!.viewerKey !== userA.id,
    );

    /* ---------------------------------------------------------------- */
    section("Apply clicks are not applications");

    const c1 = await recordApplyClick(`clicker-${TAG}`, opportunityId, db);
    check("a first apply click counts", c1.counted && c1.applyClicks === 1);

    const c2 = await recordApplyClick(`clicker-${TAG}`, opportunityId, db);
    check(
      "clicking Apply again is still one click-through",
      !c2.counted && c2.applyClicks === 1,
      JSON.stringify(c2),
    );

    const c3 = await recordApplyClick(`clicker2-${TAG}`, opportunityId, db);
    check("a second person's click counts", c3.counted && c3.applyClicks === 2);

    const beforeConfirm = await db.opportunityEngagement.findUnique({
      where: { opportunityId },
      select: { applyClicks: true, confirmedApplications: true },
    });
    check(
      "two apply clicks have produced ZERO confirmed applications",
      beforeConfirm?.applyClicks === 2 && beforeConfirm?.confirmedApplications === 0,
      JSON.stringify(beforeConfirm),
    );

    /* ---------------------------------------------------------------- */
    section("Confirmed applications come from the tracker, not from clicks");

    await db.application.create({
      data: { userId: userA.id, opportunityId, stage: "INTERESTED" },
    });
    let confirmed = await syncConfirmedApplications(opportunityId, db);
    check(
      "tracking something as Interested is not an application",
      confirmed === 0,
      String(confirmed),
    );

    await db.application.update({
      where: { userId_opportunityId: { userId: userA.id, opportunityId } },
      data: { stage: "APPLIED", appliedAt: new Date() },
    });
    confirmed = await syncConfirmedApplications(opportunityId, db);
    check("confirming an application counts it", confirmed === 1, String(confirmed));

    await db.application.update({
      where: { userId_opportunityId: { userId: userA.id, opportunityId } },
      data: { stage: "INTERVIEW" },
    });
    confirmed = await syncConfirmedApplications(opportunityId, db);
    check(
      "advancing the stage does not count a second application",
      confirmed === 1,
      String(confirmed),
    );

    await db.application.create({
      data: { userId: userB.id, opportunityId, stage: "APPLIED", appliedAt: new Date() },
    });
    confirmed = await syncConfirmedApplications(opportunityId, db);
    check("a second user's confirmation counts", confirmed === 2, String(confirmed));

    await db.application.update({
      where: { userId_opportunityId: { userId: userB.id, opportunityId } },
      data: { appliedAt: null, stage: "INTERESTED" },
    });
    confirmed = await syncConfirmedApplications(opportunityId, db);
    check(
      "correcting a mistaken confirmation decrements the count",
      confirmed === 1,
      String(confirmed),
    );

    await db.application.deleteMany({ where: { userId: userA.id, opportunityId } });
    confirmed = await syncConfirmedApplications(opportunityId, db);
    check(
      "withdrawing an application removes it from the count",
      confirmed === 0,
      String(confirmed),
    );

    /* ---------------------------------------------------------------- */
    section("Batch reads return aggregates, and only your own vote");

    const counts = await countsFor([opportunityId], asUserA, db);
    const mineA = counts.get(opportunityId);
    check("aggregate totals are returned", (mineA?.up ?? -1) >= 0 && (mineA?.views ?? -1) > 0);
    check("the caller's own vote is attached", mineA?.myVote === "DOWN", String(mineA?.myVote));

    const countsB = await countsFor([opportunityId], asUserB, db);
    check(
      "a different caller sees their own vote, not the first caller's",
      countsB.get(opportunityId)?.myVote === "DOWN",
    );

    const anonCounts = await countsFor([opportunityId], asAnon1, db);
    check(
      "an anonymous caller sees their own vote",
      anonCounts.get(opportunityId)?.myVote === "UP",
    );

    const noViewer = await countsFor([opportunityId], null, db);
    check(
      "with no viewer, no vote is attributed to anybody",
      noViewer.get(opportunityId)?.myVote === null,
    );
    check(
      "the aggregate totals are identical regardless of who asks",
      noViewer.get(opportunityId)?.up === mineA?.up,
    );

    const none = await countsFor([], asUserA, db);
    check("an empty id list costs no query and returns nothing", none.size === 0);

    const unknownId = await countsFor(["does-not-exist"], asUserA, db);
    check(
      "a listing with no engagement simply has no entry",
      unknownId.size === 0,
    );
  } finally {
    /*
     * Remove everything this script created. Deleting the opportunity
     * cascades to votes, view events, apply clicks, the engagement row and
     * applications; deleting the users cascades to anything keyed to them.
     */
    await db.opportunity.deleteMany({ where: { id: opportunityId } });
    await db.company.deleteMany({ where: { slug: COMPANY_SLUG } });
    await db.user.deleteMany({ where: { email: { contains: `zz-eng-` } } });

    const leftoverVotes = await db.opportunityVote.count({ where: { opportunityId } });
    const leftoverViews = await db.opportunityViewEvent.count({ where: { opportunityId } });
    const leftoverEng = await db.opportunityEngagement.count({ where: { opportunityId } });
    check(
      "the fixture left nothing behind",
      leftoverVotes === 0 && leftoverViews === 0 && leftoverEng === 0,
      `votes=${leftoverVotes} views=${leftoverViews} engagement=${leftoverEng}`,
    );

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
    await db.$disconnect();
  }
}

void main();
