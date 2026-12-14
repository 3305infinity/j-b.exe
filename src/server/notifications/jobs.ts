import "server-only";

import type { PrismaClient } from "@prisma/client";

import { VISIBLE_PUBLIC } from "@/server/catalog/where";
import { getPrisma } from "@/server/db";
import { raise } from "@/server/notifications/dispatch";
import { parseSettings } from "@/server/notifications/settings";
import { buildMyOpportunities } from "@/server/recommendations/my-opportunities";

/**
 * The four notification producers that are not saved searches.
 *
 * Every one of them follows the same two rules, which between them are the
 * whole reliability story:
 *
 *   * **The dedupe key is derived from the event, never from the run.** A
 *     deadline reminder is `deadline:<user>:<job>:<days>d` — re-running the
 *     job on the same day produces the same key and writes nothing. Keys
 *     that include a timestamp or a random id would make every retry a new
 *     notification.
 *
 *   * **Nothing is invented.** A deadline reminder requires a deadline the
 *     employer stated. A follow-up requires an application the user
 *     recorded. No reminder is ever generated from an inferred date.
 */

/* -------------------------------------------------------------------------- */
/*                               New matches                                  */
/* -------------------------------------------------------------------------- */

export interface ProducerResult {
  /** Users considered. */
  users: number;
  /** Notifications actually recorded (duplicates excluded). */
  raised: number;
  /** Events that were already notified. */
  duplicates: number;
}

const EMPTY: ProducerResult = { users: 0, raised: 0, duplicates: 0 };

/**
 * Tells people about listings that arrived since we last told them.
 *
 * One notification per user per run, not one per listing: ingestion can add
 * forty matching rows in a single sync, and forty notifications is a
 * notification nobody reads. The count and the top few are in the body; the
 * page has the rest.
 */
export async function runNewMatches(
  options: { db?: PrismaClient; now?: Date } = {},
): Promise<ProducerResult> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();

  // Only users who have something to match on. Everyone else would get
  // "here are some jobs", which is what Explore is for.
  const users = await db.user.findMany({
    where: { onboardedAt: { not: null } },
    select: { id: true, notificationSettings: true },
  });

  const out = { ...EMPTY, users: users.length };

  for (const user of users) {
    const settings = parseSettings(user.notificationSettings);
    if (!settings.kinds.NEW_MATCH) continue;

    const mine = await buildMyOpportunities(user.id, { db, now, limit: 50 });
    const fresh = mine.items.filter((item) => item.bucket === "NEW_MATCH");

    if (fresh.length === 0) continue;

    const top = fresh.slice(0, 5);

    /*
     * The key names the newest listing in the batch. Two runs that find
     * the same newest listing are the same event; a run that finds a newer
     * one is a new event, and the listings in between are still named in
     * its body.
     */
    const result = await raise(
      {
        userId: user.id,
        kind: "NEW_MATCH",
        title:
          fresh.length === 1
            ? "A new opportunity matches your profile"
            : `${fresh.length} new opportunities match your profile`,
        body: [
          ...top.map((item) => {
            const why = item.reasons[0]?.label;
            return `• ${item.job.title} at ${item.job.companyName}${
              why ? ` — ${why}` : ""
            }`;
          }),
          ...(fresh.length > top.length
            ? ["", `…and ${fresh.length - top.length} more.`]
            : []),
        ].join("\n"),
        href: "/my-opportunities",
        opportunityId: fresh[0].job.id,
        dedupeKey: `new-match:${user.id}:${fresh[0].job.id}`,
      },
      db,
      now,
    );

    if (result.duplicate) out.duplicates++;
    else if (result.notificationId) out.raised++;
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/*                            Deadline reminders                              */
/* -------------------------------------------------------------------------- */

/**
 * Reminds people about deadlines on listings they saved or applied to.
 *
 * Scoped to listings the user has acted on. A reminder about a job they
 * never looked at is an advertisement, and sending it under the word
 * "reminder" is the kind of thing that gets a sender filtered permanently.
 *
 * The lead days come from the user's own settings, and each lead gets its
 * own dedupe key, so "3 days" and "1 day" are two reminders and neither can
 * repeat.
 */
export async function runDeadlineReminders(
  options: { db?: PrismaClient; now?: Date } = {},
): Promise<ProducerResult> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();

  const users = await db.user.findMany({
    select: { id: true, notificationSettings: true },
  });

  const out = { ...EMPTY, users: users.length };

  for (const user of users) {
    const settings = parseSettings(user.notificationSettings);
    if (!settings.kinds.DEADLINE) continue;
    if (settings.deadlineLeadDays.length === 0) continue;

    const widest = Math.max(...settings.deadlineLeadDays);
    const horizon = new Date(now.getTime() + (widest + 1) * 86_400_000);

    /*
     * Saved and applied, in one query each, then merged. A listing can be
     * both; the Map keyed on id is what stops it producing two reminders.
     */
    const [saved, applied] = await Promise.all([
      db.savedOpportunity.findMany({
        where: {
          userId: user.id,
          opportunity: {
            deadline: { gt: now, lte: horizon },
            ...VISIBLE_PUBLIC,
          },
        },
        select: {
          opportunity: {
            select: {
              id: true,
              title: true,
              slug: true,
              deadline: true,
              company: { select: { name: true } },
            },
          },
        },
      }),
      db.application.findMany({
        where: {
          userId: user.id,
          // A rejection is not a deadline to meet.
          stage: { notIn: ["REJECTED", "OFFER"] },
          opportunity: {
            deadline: { gt: now, lte: horizon },
            ...VISIBLE_PUBLIC,
          },
        },
        select: {
          opportunity: {
            select: {
              id: true,
              title: true,
              slug: true,
              deadline: true,
              company: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    const jobs = new Map(
      [...saved, ...applied].map((row) => [row.opportunity.id, row.opportunity]),
    );

    for (const job of jobs.values()) {
      if (!job.deadline) continue;

      const daysLeft = Math.ceil(
        (job.deadline.getTime() - now.getTime()) / 86_400_000,
      );

      // The reminder fires on the day the lead is reached, not every day
      // after it. `includes` rather than `<=` is what makes that true.
      if (!settings.deadlineLeadDays.includes(daysLeft)) continue;

      const when =
        daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;

      const result = await raise(
        {
          userId: user.id,
          kind: "DEADLINE",
          title: `${job.title} closes ${when}`,
          body:
            `${job.title} at ${job.company.name} closes ${when}, on ` +
            `${job.deadline.toISOString().slice(0, 10)}. ` +
            `This is the deadline the employer stated.`,
          href: `/opportunities/${job.slug}`,
          opportunityId: job.id,
          dedupeKey: `deadline:${user.id}:${job.id}:${daysLeft}d`,
        },
        db,
        now,
      );

      if (result.duplicate) out.duplicates++;
      else if (result.notificationId) out.raised++;
    }
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/*                         Application follow-ups                             */
/* -------------------------------------------------------------------------- */

/**
 * Nudges applications that have sat in one stage too long.
 *
 * The nudge says what the user themselves recorded and when — it never
 * claims to know anything about the employer's side, because it does not.
 * Terminal stages are excluded: nobody needs chasing about a rejection.
 */
export async function runApplicationFollowUps(
  options: { db?: PrismaClient; now?: Date } = {},
): Promise<ProducerResult> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();

  const users = await db.user.findMany({
    select: { id: true, notificationSettings: true },
  });

  const out = { ...EMPTY, users: users.length };

  for (const user of users) {
    const settings = parseSettings(user.notificationSettings);
    if (!settings.kinds.APPLICATION_FOLLOWUP) continue;
    if (settings.followUpAfterDays <= 0) continue;

    const cutoff = new Date(
      now.getTime() - settings.followUpAfterDays * 86_400_000,
    );

    const stale = await db.application.findMany({
      where: {
        userId: user.id,
        stage: { notIn: ["REJECTED", "OFFER"] },
        updatedAt: { lt: cutoff },
      },
      select: {
        id: true,
        stage: true,
        updatedAt: true,
        opportunity: {
          select: { id: true, title: true, slug: true, company: { select: { name: true } } },
        },
      },
      take: 20,
    });

    for (const application of stale) {
      const days = Math.floor(
        (now.getTime() - application.updatedAt.getTime()) / 86_400_000,
      );

      /*
       * The key rounds the age down to a whole week. Without rounding,
       * every day past the cutoff would be a fresh event and the user
       * would be nudged daily about the same application forever.
       */
      const week = Math.floor(days / 7);

      const result = await raise(
        {
          userId: user.id,
          kind: "APPLICATION_FOLLOWUP",
          title: `Still waiting on ${application.opportunity.company.name}?`,
          body:
            `You marked ${application.opportunity.title} at ` +
            `${application.opportunity.company.name} as ` +
            `${application.stage.toLowerCase()} ${days} days ago and have ` +
            `not updated it since. If something has moved, updating the ` +
            `stage keeps your pipeline honest.`,
          href: `/applications`,
          opportunityId: application.opportunity.id,
          dedupeKey: `followup:${application.id}:${application.stage}:w${week}`,
        },
        db,
        now,
      );

      if (result.duplicate) out.duplicates++;
      else if (result.notificationId) out.raised++;
    }
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/*                                  Digest                                    */
/* -------------------------------------------------------------------------- */

/**
 * The roll-up.
 *
 * This is the only producer that reaches the inbox on a fixed schedule, and
 * it is deliberately the one that carries new matches: a match is a
 * frequent event, and one email per match is how a useful product becomes
 * something people filter.
 *
 * Nothing is sent when there is nothing to say. An empty digest trains
 * people to ignore the full one.
 */
export async function runDigest(
  options: {
    db?: PrismaClient;
    now?: Date;
    frequency?: "DAILY" | "WEEKLY";
  } = {},
): Promise<ProducerResult> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();
  const frequency = options.frequency ?? "DAILY";

  const users = await db.user.findMany({
    where: { onboardedAt: { not: null } },
    select: { id: true, notificationSettings: true },
  });

  const out = { ...EMPTY, users: 0 };

  for (const user of users) {
    const settings = parseSettings(user.notificationSettings);
    if (settings.digest !== frequency) continue;
    if (!settings.kinds.DIGEST) continue;

    out.users++;

    const mine = await buildMyOpportunities(user.id, { db, now, limit: 60 });

    const fresh = mine.items.filter((item) => item.bucket === "NEW_MATCH");
    const closing = mine.items.filter((item) => item.bucket === "CLOSING_SOON");

    if (fresh.length === 0 && closing.length === 0) continue;

    const lines: string[] = [];

    if (fresh.length > 0) {
      lines.push(
        `${fresh.length} new ${fresh.length === 1 ? "match" : "matches"}:`,
        ...fresh.slice(0, 8).map((item) => {
          const why = item.reasons[0]?.label;
          return `• ${item.job.title} at ${item.job.companyName}${why ? ` — ${why}` : ""}`;
        }),
      );
      if (fresh.length > 8) lines.push(`…and ${fresh.length - 8} more.`);
    }

    if (closing.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push(
        `Closing soon:`,
        ...closing.slice(0, 5).map((item) => {
          const date = item.job.deadline?.slice(0, 10) ?? "";
          return `• ${item.job.title} at ${item.job.companyName} — closes ${date}`;
        }),
      );
    }

    /*
     * Keyed on the calendar day (or ISO week), so the digest job can run
     * hourly, be retried, or be kicked by hand without anyone receiving
     * two digests for one period.
     */
    const period =
      frequency === "DAILY"
        ? now.toISOString().slice(0, 10)
        : isoWeek(now);

    const result = await raise(
      {
        userId: user.id,
        kind: "DIGEST",
        title:
          fresh.length > 0
            ? `${fresh.length} new ${fresh.length === 1 ? "opportunity" : "opportunities"} for you`
            : `${closing.length} of your opportunities close soon`,
        body: lines.join("\n"),
        href: "/my-opportunities",
        dedupeKey: `digest:${frequency}:${user.id}:${period}`,
      },
      db,
      now,
    );

    if (result.duplicate) out.duplicates++;
    else if (result.notificationId) out.raised++;
  }

  return out;
}

/** ISO-8601 week, e.g. `2026-W50`. Weeks start Monday. */
export function isoWeek(date: Date): string {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  // Thursday decides the year an ISO week belongs to.
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
