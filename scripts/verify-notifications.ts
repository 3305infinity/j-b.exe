import "dotenv/config";

/**
 * The personalisation and notification system, tested against a real
 * database.
 *
 *     npm run verify:notifications
 *     npm run verify:notifications -- --send you@example.com
 *
 * The second form is the one that matters. Everything else here proves the
 * logic; `--send` proves that a message actually leaves this machine and
 * arrives, using whatever EMAIL_TRANSPORT is configured. Until that passes
 * against a real inbox, the honest claim is "delivery is implemented and
 * untested end to end", not "alerts work".
 *
 * ## What this creates
 *
 * A throwaway user, company and opportunity, all prefixed `verify-notify-`,
 * and all deleted in `cleanup()` whether the run passes or fails. It writes
 * to the real database because the things most likely to be wrong — the
 * unique dedupe key, the claim-then-send update, cascade deletes — are
 * exactly the things an in-memory fake would not reproduce.
 */
import { randomUUID } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import {
  __setTransport,
  emailDeliveryConfigured,
  emailTransportName,
  scrubTransportError,
  sendEmail,
  type EmailTransport,
  type OutboundEmail,
} from "../src/server/auth/email";
import { getPrisma } from "../src/server/db";
import { deliverPending, raise } from "../src/server/notifications/dispatch";
import {
  newMatchesFor,
  runAlert,
} from "../src/server/notifications/alerts";
import {
  runApplicationFollowUps,
  runDeadlineReminders,
  isoWeek,
} from "../src/server/notifications/jobs";
import {
  DEFAULT_SETTINGS,
  channelsFor,
  isPaused,
  mergeSettings,
  parseSettings,
} from "../src/server/notifications/settings";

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

const TAG = `verify-notify-${randomUUID().slice(0, 8)}`;

/* -------------------------------------------------------------------------- */
/*                        A transport that records                            */
/* -------------------------------------------------------------------------- */

const outbox: OutboundEmail[] = [];

const capturingTransport: EmailTransport = {
  name: "capture",
  delivers: true,
  async send(message) {
    outbox.push(message);
  },
};

/** Fails a set number of times, then succeeds. For the retry test. */
function flakyTransport(failures: number): EmailTransport {
  let seen = 0;
  return {
    name: "flaky",
    delivers: true,
    async send(message) {
      seen++;
      if (seen <= failures) throw new Error(`simulated failure ${seen}`);
      outbox.push(message);
    },
  };
}

/* -------------------------------------------------------------------------- */

interface Fixture {
  userId: string;
  companyId: string;
  /** Closes in 3 days. */
  soonId: string;
  /** No deadline at all. */
  openId: string;
}

async function seed(db: PrismaClient): Promise<Fixture> {
  const user = await db.user.create({
    data: {
      email: `${TAG}@example.invalid`,
      name: "Verify Notify",
      emailVerified: true,
      onboardedAt: new Date(),
      gradYear: 2027,
      degree: "B.Tech",
      branch: "Computer Science",
      skills: ["python", "sql"],
      preferredTypes: ["INTERNSHIP"],
      preferredLocations: ["Bengaluru"],
    },
    select: { id: true },
  });

  const company = await db.company.create({
    data: { name: `${TAG} Labs`, slug: TAG, mark: "V" },
    select: { id: true },
  });

  const now = Date.now();

  const soon = await db.opportunity.create({
    data: {
      slug: `${TAG}-soon`,
      title: "Data Intern",
      companyId: company.id,
      type: "INTERNSHIP",
      roleCategory: "DATA",
      location: "Bengaluru, India",
      country: "India",
      mode: "ONSITE",
      skills: ["python"],
      deadline: new Date(now + 3 * 86_400_000),
      applicationUrl: "https://example.invalid/apply/soon",
      lifecycle: "ACTIVE",
      publication: "PUBLISHED",
    },
    select: { id: true },
  });

  const open = await db.opportunity.create({
    data: {
      slug: `${TAG}-open`,
      title: "Backend Intern",
      companyId: company.id,
      type: "INTERNSHIP",
      roleCategory: "ENGINEERING",
      location: "Bengaluru, India",
      country: "India",
      mode: "ONSITE",
      skills: ["sql"],
      applicationUrl: "https://example.invalid/apply/open",
      lifecycle: "ACTIVE",
      publication: "PUBLISHED",
    },
    select: { id: true },
  });

  return {
    userId: user.id,
    companyId: company.id,
    soonId: soon.id,
    openId: open.id,
  };
}

async function cleanup(db: PrismaClient) {
  // Cascades take the notifications, deliveries, saves and applications.
  await db.opportunity.deleteMany({ where: { slug: { startsWith: TAG } } });
  await db.company.deleteMany({ where: { slug: TAG } });
  await db.user.deleteMany({ where: { email: `${TAG}@example.invalid` } });
}

/* -------------------------------------------------------------------------- */

async function main() {
  const sendTo = process.argv.includes("--send")
    ? process.argv[process.argv.indexOf("--send") + 1]
    : null;

  /* ================================================================== */
  /*
   * The real send runs first, before anything swaps the transport out.
   * The configured transport is a module-level singleton built from the
   * environment at import time; testing it after `__setTransport` would be
   * testing the stub.
   */
  if (sendTo) {
    console.log(`Real delivery to ${sendTo}\n`);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sendTo)) {
      check("the --send address is a valid address", false, sendTo);
    } else {
      const delivers = emailDeliveryConfigured();

      try {
        await sendEmail({
          to: sendTo,
          subject: `J*B Finder — delivery test ${TAG}`,
          text: [
            "This is a delivery test from J*B Finder.",
            "",
            `Transport: ${emailTransportName()}`,
            `Sent at:   ${new Date().toISOString()}`,
            `Run tag:   ${TAG}`,
            "",
            "If you are reading this in an inbox, outbound email works.",
          ].join("\n"),
        });

        check(
          delivers
            ? `a real message was accepted by the ${emailTransportName()} transport`
            : `no SMTP transport is configured — the message was printed, not sent`,
          true,
        );

        if (!delivers) {
          console.log(
            "\n  NOTE  EMAIL_TRANSPORT is not \"smtp\", so nothing left this " +
              "machine.\n        Set SMTP_* and EMAIL_FROM, then re-run with " +
              "--send to prove the inbox.\n",
          );
        }
      } catch (error) {
        check(
          "the real send succeeded",
          false,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  /* ================================================================== */
  console.log("\nSettings: defaults, parsing and bounds\n");

  {
    const fresh = parseSettings(null);
    check(
      "null settings read as the defaults, not as silence",
      fresh.channels.email === true && fresh.digest === "DAILY",
      JSON.stringify(fresh.channels),
    );

    const injected = parseSettings({
      paused: false,
      evil: "payload",
      channels: { email: false, backdoor: true },
      telegramChatId: "'; DROP TABLE users--",
      deadlineLeadDays: [999, -5, 3, 3],
      followUpAfterDays: 1e9,
    });

    check(
      "an unknown top-level key is dropped",
      !("evil" in injected),
      Object.keys(injected).join(","),
    );
    check(
      "an unknown channel is dropped",
      !("backdoor" in injected.channels),
      Object.keys(injected.channels).join(","),
    );
    check(
      "a non-numeric Telegram chat id is rejected",
      injected.telegramChatId === null,
      String(injected.telegramChatId),
    );
    check(
      "out-of-range lead days are clamped and de-duplicated",
      JSON.stringify(injected.deadlineLeadDays) === "[3]",
      JSON.stringify(injected.deadlineLeadDays),
    );
    check(
      "an absurd follow-up window falls back to the default",
      injected.followUpAfterDays === DEFAULT_SETTINGS.followUpAfterDays,
      String(injected.followUpAfterDays),
    );
    check(
      "in-app can never be switched off",
      injected.channels.inApp === true,
    );

    const merged = mergeSettings(DEFAULT_SETTINGS, {
      kinds: { DEADLINE: false },
    });
    check(
      "a partial update leaves the other kinds alone",
      merged.kinds.DEADLINE === false && merged.kinds.DIGEST === true,
      JSON.stringify(merged.kinds),
    );
  }

  /* ================================================================== */
  console.log("\nChannel selection");

  {
    const settings = parseSettings(null);

    check(
      "a new match goes in-app only, never straight to the inbox",
      JSON.stringify(channelsFor(settings, "NEW_MATCH")) === '["IN_APP"]',
      JSON.stringify(channelsFor(settings, "NEW_MATCH")),
    );
    check(
      "a digest is allowed to reach the inbox",
      channelsFor(settings, "DIGEST").includes("EMAIL"),
      JSON.stringify(channelsFor(settings, "DIGEST")),
    );
    check(
      "a disabled kind yields no channels at all",
      channelsFor(
        mergeSettings(settings, { kinds: { DEADLINE: false } }),
        "DEADLINE",
      ).length === 0,
    );
    check(
      "pausing silences every kind",
      channelsFor(mergeSettings(settings, { paused: true }), "DEADLINE")
        .length === 0,
    );

    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();

    check(
      "a pause with a future end date is in force",
      isPaused(mergeSettings(settings, { pausedUntil: future })),
    );
    check(
      "a pause whose end date has passed is over",
      !isPaused(mergeSettings(settings, { pausedUntil: past })),
    );
    check(
      "Telegram stays off without a chat id, even when switched on",
      !channelsFor(
        mergeSettings(settings, { channels: { telegram: true } }),
        "DIGEST",
      ).includes("TELEGRAM"),
    );
  }

  /* ================================================================== */
  console.log("\nCredential scrubbing");

  {
    const before = {
      user: process.env.SMTP_USER,
      password: process.env.SMTP_PASSWORD,
    };
    process.env.SMTP_USER = "postmaster@mg.example.com";
    process.env.SMTP_PASSWORD = "hunter2-very-secret";

    const scrubbed = scrubTransportError(
      "535 5.7.8 Authentication failed for postmaster@mg.example.com " +
        "with password hunter2-very-secret",
    );

    check(
      "the password never survives into a stored error",
      !scrubbed.includes("hunter2-very-secret"),
      scrubbed,
    );
    check(
      "the address never survives into a stored error",
      !scrubbed.includes("postmaster@mg.example.com"),
      scrubbed,
    );
    check(
      "a credential inside a URL is redacted",
      !scrubTransportError("smtps://bob:pw123@smtp.example.com").includes(
        "pw123",
      ),
      scrubTransportError("smtps://bob:pw123@smtp.example.com"),
    );

    process.env.SMTP_USER = before.user;
    process.env.SMTP_PASSWORD = before.password;
  }

  /* ================================================================== */
  console.log("\nISO week keys");

  {
    check(
      "a Monday and the Sunday after it share a week key",
      isoWeek(new Date("2026-12-07T00:00:00Z")) ===
        isoWeek(new Date("2026-12-13T23:59:00Z")),
      `${isoWeek(new Date("2026-12-07T00:00:00Z"))} vs ${isoWeek(new Date("2026-12-13T23:59:00Z"))}`,
    );
    check(
      "the next Monday starts a new week key",
      isoWeek(new Date("2026-12-13T00:00:00Z")) !==
        isoWeek(new Date("2026-12-14T00:00:00Z")),
    );
  }

  /* ================================================================== */

  if (!process.env.DATABASE_URL) {
    console.log("\nDATABASE_URL is not set — skipping the database tests.");
    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
    return;
  }

  const db = getPrisma();
  let fixture: Fixture | null = null;

  try {
    await cleanup(db);
    fixture = await seed(db);

    /* ================================================================== */
    console.log("\nDeduplication");

    __setTransport(capturingTransport);
    outbox.length = 0;

    {
      const key = `verify:${TAG}:dedupe`;

      const first = await raise({
        userId: fixture.userId,
        kind: "DEADLINE",
        title: "First",
        body: "First body",
        dedupeKey: key,
      });

      const second = await raise({
        userId: fixture.userId,
        kind: "DEADLINE",
        // Different text, same event. Content-based dedupe would miss it.
        title: "Second, worded differently",
        body: "Second body",
        dedupeKey: key,
      });

      check(
        "the first raise records a notification",
        first.notificationId !== null,
      );
      check(
        "the same event raised twice is recorded once",
        second.duplicate && second.notificationId === null,
        JSON.stringify(second),
      );

      const count = await db.notification.count({
        where: { userId: fixture.userId, dedupeKey: key },
      });
      check("exactly one row exists for that event", count === 1, String(count));
    }

    /* ================================================================== */
    console.log("\nPreferences are honoured at raise time");

    {
      await db.user.update({
        where: { id: fixture.userId },
        data: {
          notificationSettings: mergeSettings(DEFAULT_SETTINGS, {
            kinds: { DEADLINE: false },
          }) as never,
        },
      });

      const result = await raise({
        userId: fixture.userId,
        kind: "DEADLINE",
        title: "Should not be delivered",
        body: "...",
        dedupeKey: `verify:${TAG}:disabled`,
      });

      const deliveries = await db.notificationDelivery.findMany({
        where: { notificationId: result.notificationId ?? "" },
        select: { channel: true, status: true },
      });

      check(
        "a disabled kind is still recorded, so the silence is explicable",
        result.notificationId !== null,
      );
      check(
        "...but every channel is marked SKIPPED",
        deliveries.length > 0 && deliveries.every((d) => d.status === "SKIPPED"),
        JSON.stringify(deliveries),
      );

      // Back to defaults for the rest of the run.
      await db.user.update({
        where: { id: fixture.userId },
        data: { notificationSettings: DEFAULT_SETTINGS as never },
      });
    }

    /* ================================================================== */
    console.log("\nDelivery, retries and status");

    {
      outbox.length = 0;
      __setTransport(capturingTransport);

      const raised = await raise({
        userId: fixture.userId,
        kind: "DIGEST",
        title: "Deliverable digest",
        body: "Two things happened.",
        href: "/my-opportunities",
        dedupeKey: `verify:${TAG}:deliver`,
      });

      check(
        "a digest is queued for email as well as in-app",
        raised.channels.includes("EMAIL"),
        JSON.stringify(raised.channels),
      );

      const first = await deliverPending({ db });

      // Found by subject, not by position: earlier blocks left their own
      // notifications pending, and the sweep takes the oldest first.
      const digestMail = outbox.find(
        (m) => m.subject === "Deliverable digest",
      );

      check(
        "the pending email is sent",
        digestMail !== undefined,
        `outbox=${outbox.length}, outcome=${JSON.stringify(first)}`,
      );

      const sentSoFar = outbox.length;
      const second = await deliverPending({ db });
      check(
        "a second sweep does not send it again",
        outbox.length === sentSoFar && second.attempted === 0,
        `outbox ${sentSoFar} -> ${outbox.length}, attempted=${second.attempted}`,
      );

      const row = await db.notificationDelivery.findFirst({
        where: {
          notification: { dedupeKey: `verify:${TAG}:deliver` },
          channel: "EMAIL",
        },
        select: { status: true, attempts: true, sentAt: true },
      });

      check(
        "the delivery is recorded as SENT with a timestamp",
        row?.status === "SENT" && row.sentAt !== null,
        JSON.stringify(row),
      );
      check(
        "it took exactly one attempt",
        row?.attempts === 1,
        String(row?.attempts),
      );

      check(
        "the email body carries the link, so it is usable from an inbox",
        digestMail?.text.includes("/my-opportunities") ?? false,
        digestMail?.text.slice(0, 160) ?? "(digest email not found)",
      );
      check(
        "the email says how to change what is sent",
        digestMail?.text.includes("/settings") ?? false,
      );
    }

    {
      /*
       * Two failures then a success. Proves the attempt counter advances,
       * the row stays PENDING while attempts remain, and the eventual
       * send happens exactly once.
       */
      outbox.length = 0;
      __setTransport(flakyTransport(2));

      await raise({
        userId: fixture.userId,
        kind: "SAVED_SEARCH",
        title: "Retried message",
        body: "...",
        dedupeKey: `verify:${TAG}:retry`,
      });

      await deliverPending({ db });

      const afterOne = await db.notificationDelivery.findFirst({
        where: {
          notification: { dedupeKey: `verify:${TAG}:retry` },
          channel: "EMAIL",
        },
        select: { status: true, attempts: true, lastError: true },
      });

      check(
        "a failed send stays PENDING while attempts remain",
        afterOne?.status === "PENDING" && afterOne.attempts === 1,
        JSON.stringify(afterOne),
      );
      check(
        "the failure reason is recorded",
        Boolean(afterOne?.lastError),
        String(afterOne?.lastError),
      );

      await deliverPending({ db });
      await deliverPending({ db });

      const afterThree = await db.notificationDelivery.findFirst({
        where: {
          notification: { dedupeKey: `verify:${TAG}:retry` },
          channel: "EMAIL",
        },
        select: { status: true, attempts: true },
      });

      check(
        "it is sent once the transport recovers",
        afterThree?.status === "SENT" && outbox.length === 1,
        `${JSON.stringify(afterThree)} outbox=${outbox.length}`,
      );
    }

    {
      // Never recovers: must end FAILED rather than retrying forever.
      outbox.length = 0;
      __setTransport(flakyTransport(99));

      await raise({
        userId: fixture.userId,
        kind: "SAVED_SEARCH",
        title: "Permanently failing",
        body: "...",
        dedupeKey: `verify:${TAG}:dead`,
      });

      for (let i = 0; i < 5; i++) await deliverPending({ db });

      const dead = await db.notificationDelivery.findFirst({
        where: {
          notification: { dedupeKey: `verify:${TAG}:dead` },
          channel: "EMAIL",
        },
        select: { status: true, attempts: true },
      });

      check(
        "a permanently failing delivery stops at FAILED",
        dead?.status === "FAILED",
        JSON.stringify(dead),
      );
      check(
        "it does not retry past the attempt ceiling",
        (dead?.attempts ?? 0) <= 3,
        String(dead?.attempts),
      );
      check(
        "the in-app copy survived the email failure",
        (await db.notificationDelivery.count({
          where: {
            notification: { dedupeKey: `verify:${TAG}:dead` },
            channel: "IN_APP",
            status: "SENT",
          },
        })) === 1,
      );
    }

    /* ================================================================== */
    console.log("\nDeadline reminders");

    __setTransport(capturingTransport);

    {
      await db.savedOpportunity.create({
        data: { userId: fixture.userId, opportunityId: fixture.soonId },
      });

      const first = await runDeadlineReminders({ db });
      const second = await runDeadlineReminders({ db });

      const reminders = await db.notification.count({
        where: { userId: fixture.userId, kind: "DEADLINE", opportunityId: fixture.soonId },
      });

      check(
        "a saved listing closing in 3 days produces a reminder",
        first.raised >= 1,
        JSON.stringify(first),
      );
      check(
        "running it again the same day sends nothing new",
        reminders === 1 && second.raised === 0,
        `reminders=${reminders}, second=${JSON.stringify(second)}`,
      );

      const open = await db.notification.count({
        where: { userId: fixture.userId, opportunityId: fixture.openId, kind: "DEADLINE" },
      });
      check(
        "a listing with no stated deadline produces no reminder",
        open === 0,
        String(open),
      );
    }

    /* ================================================================== */
    console.log("\nDismissal");

    {
      await db.dismissedOpportunity.create({
        data: { userId: fixture.userId, opportunityId: fixture.openId },
      });

      const alert = await db.alert.create({
        data: {
          userId: fixture.userId,
          name: "Bengaluru internships",
          query: "type=INTERNSHIP&scope=india",
          frequency: "INSTANT",
          // Watermark before the fixtures, so both are candidates.
          lastRunAt: new Date(Date.now() - 86_400_000),
        },
      });

      const result = await runAlert(alert, { db });

      const notification = await db.notification.findFirst({
        where: { userId: fixture.userId, kind: "SAVED_SEARCH" },
        select: { body: true },
      });

      check(
        "a saved search finds new results",
        result.found > 0,
        JSON.stringify(result),
      );
      check(
        "a dismissed listing is not offered by an alert",
        !notification?.body.includes("Backend Intern"),
        notification?.body.slice(0, 200) ?? "(no notification)",
      );

      // Re-run with the watermark the first run wrote.
      const reloaded = await db.alert.findUniqueOrThrow({
        where: { id: alert.id },
      });
      const again = await runAlert(reloaded, { db });

      check(
        "re-running the same saved search reports nothing new",
        again.found === 0,
        JSON.stringify(again),
      );

      // Keyed on the prefix the alert runner uses. Counting by kind alone
      // would also catch the retry fixtures raised earlier in this run.
      const count = await db.notification.count({
        where: {
          userId: fixture.userId,
          dedupeKey: { startsWith: `saved-search:${alert.id}:` },
        },
      });
      check(
        "...and raises no second notification",
        count === 1,
        String(count),
      );
    }

    /* ================================================================== */
    console.log("\nThe watermark follows ingestion, not the posting date");

    {
      /*
       * The bug this exists for: the scan used to order by the employer's
       * postedAt and filter by our createdAt. A listing ingested minutes
       * ago but posted weeks back sorted below the scan limit and was
       * never reported, while the run looked clean.
       *
       * This listing is brand new to us and carries a posting date from
       * two years ago, which is the exact shape that was being missed.
       */
      const stale = await db.opportunity.create({
        data: {
          slug: `${TAG}-old-posting`,
          title: "Quietly Ingested Intern",
          companyId: fixture.companyId,
          type: "INTERNSHIP",
          roleCategory: "ENGINEERING",
          location: "Bengaluru, India",
          country: "India",
          mode: "ONSITE",
          postedAt: new Date("2024-01-01T00:00:00Z"),
          applicationUrl: "https://example.invalid/apply/old",
          lifecycle: "ACTIVE",
          publication: "PUBLISHED",
        },
        select: { id: true },
      });

      const watermarked = await db.alert.create({
        data: {
          userId: fixture.userId,
          name: "Old posting date",
          query: "type=INTERNSHIP",
          frequency: "INSTANT",
          lastRunAt: new Date(Date.now() - 60_000),
        },
      });

      const found = await newMatchesFor(watermarked, { db });

      check(
        "a newly ingested listing with an old posting date is still found",
        found.some((job) => job.id === stale.id),
        `${found.length} found`,
      );

      await db.alert.delete({ where: { id: watermarked.id } });
    }

    /* ================================================================== */
    console.log("\nFrequency floors");

    {
      const daily = await db.alert.create({
        data: {
          userId: fixture.userId,
          name: "Daily band",
          query: "type=INTERNSHIP",
          frequency: "DAILY",
          lastRunAt: new Date(Date.now() - 86_400_000),
          lastNotifiedAt: new Date(Date.now() - 60_000),
        },
      });

      const held = await runAlert(daily, { db });

      check(
        "a daily alert notified a minute ago is held, not sent",
        !held.notified && held.found > 0,
        JSON.stringify(held),
      );

      const after = await db.alert.findUniqueOrThrow({
        where: { id: daily.id },
        select: { lastRunAt: true },
      });
      check(
        "a held alert does not advance its watermark, so nothing is lost",
        after.lastRunAt?.getTime() === daily.lastRunAt?.getTime(),
        `${after.lastRunAt?.toISOString()} vs ${daily.lastRunAt?.toISOString()}`,
      );

      const off = await db.alert.create({
        data: {
          userId: fixture.userId,
          name: "Off band",
          query: "type=INTERNSHIP",
          frequency: "OFF",
          lastRunAt: new Date(Date.now() - 86_400_000),
        },
      });

      const silent = await runAlert(off, { db });
      check(
        "a saved search set to OFF never notifies",
        !silent.notified,
        JSON.stringify(silent),
      );
    }

    /* ================================================================== */
    console.log("\nApplication follow-ups");

    {
      await db.application.create({
        data: {
          userId: fixture.userId,
          opportunityId: fixture.soonId,
          stage: "APPLIED",
          appliedAt: new Date(Date.now() - 30 * 86_400_000),
        },
      });

      // updatedAt is maintained by Prisma, so it is pushed back directly.
      await db.$executeRawUnsafe(
        `UPDATE "Application" SET "updatedAt" = NOW() - INTERVAL '30 days'
         WHERE "userId" = $1 AND "opportunityId" = $2`,
        fixture.userId,
        fixture.soonId,
      );

      const first = await runApplicationFollowUps({ db });
      const second = await runApplicationFollowUps({ db });

      check(
        "an application untouched for 30 days is nudged",
        first.raised >= 1,
        JSON.stringify(first),
      );
      check(
        "it is not nudged again the next day",
        second.raised === 0,
        JSON.stringify(second),
      );

      await db.application.updateMany({
        where: { userId: fixture.userId, opportunityId: fixture.soonId },
        data: { stage: "REJECTED" },
      });

      const rejectedBefore = await db.notification.count({
        where: { userId: fixture.userId, kind: "APPLICATION_FOLLOWUP" },
      });
      await runApplicationFollowUps({ db });
      const rejectedAfter = await db.notification.count({
        where: { userId: fixture.userId, kind: "APPLICATION_FOLLOWUP" },
      });

      check(
        "a rejected application is never chased",
        rejectedBefore === rejectedAfter,
        `${rejectedBefore} -> ${rejectedAfter}`,
      );
    }

    /* ================================================================== */
    console.log("\nIsolation between users");

    {
      const other = await db.user.create({
        data: { email: `${TAG}-other@example.invalid`, name: "Other" },
        select: { id: true },
      });

      const mine = await db.notification.count({
        where: { userId: fixture.userId },
      });
      const theirs = await db.notification.count({
        where: { userId: other.id },
      });

      check(
        "a second account sees none of the first account's notifications",
        theirs === 0 && mine > 0,
        `mine=${mine}, theirs=${theirs}`,
      );

      await db.user.delete({ where: { id: other.id } });
    }

    /* ================================================================== */
    console.log("\nCascade on delete");

    {
      const before = await db.notificationDelivery.count({
        where: { notification: { userId: fixture.userId } },
      });

      await db.user.delete({ where: { id: fixture.userId } });

      const after = await db.notificationDelivery.count({
        where: { notification: { userId: fixture.userId } },
      });

      check(
        "deleting an account removes its notifications and deliveries",
        before > 0 && after === 0,
        `${before} -> ${after}`,
      );

      fixture = { ...fixture, userId: "" };
    }

  } finally {
    await cleanup(db);
    __setTransport(capturingTransport);
  }

  console.log(`\n${passed} passed, ${failed} failed`);

  if (!sendTo) {
    console.log(
      "\nNo inbox was tested. Run with `--send you@example.com` and a " +
        "configured\nEMAIL_TRANSPORT=smtp to prove delivery end to end.",
    );
  }

  if (failed > 0) process.exitCode = 1;
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
