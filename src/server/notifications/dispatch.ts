import "server-only";

import type {
  NotificationChannel,
  NotificationKind,
  PrismaClient,
} from "@prisma/client";

import { getPrisma } from "@/server/db";
import { emailDeliveryConfigured, sendEmail } from "@/server/auth/email";
import { channelsFor, parseSettings } from "@/server/notifications/settings";
import { sendTelegram } from "@/server/notifications/telegram";

/**
 * Deciding, recording and delivering a notification.
 *
 * ## Two steps, never one
 *
 * `raise()` decides and records. `deliver()` sends. They are separate calls
 * because they fail differently: deciding is a database write that either
 * happens or does not, while sending is a network call that can time out
 * after the remote end has already accepted the message. Fusing them means
 * a timeout either loses the notification or sends it twice.
 *
 * Between them sits the unique `dedupeKey`. The caller computes it from the
 * event — never from the message text, which can repeat — and a second
 * attempt at the same event collides and does nothing. This is what makes
 * every job here safe to retry, which BullMQ will do.
 *
 * ## What is never sent
 *
 * A user who has the kind switched off, or has paused notifications, still
 * gets a row: the deliveries are marked SKIPPED. "I didn't get it" then has
 * an answer in the database. Silence that leaves no trace is unsupportable.
 */

export interface RaiseInput {
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  href?: string | null;
  opportunityId?: string | null;
  /**
   * Stable identity of the event. Must be derived from *what happened*,
   * not from when the job ran — `new-match:u1:o9`, not `new-match:<uuid>`.
   */
  dedupeKey: string;
}

export interface RaiseResult {
  /** Null when this event had already been notified. */
  notificationId: string | null;
  channels: NotificationChannel[];
  /** True when the dedupe key already existed. */
  duplicate: boolean;
}

type Db = PrismaClient;

/** Postgres unique-violation. The signal that a dedupe key already exists. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "P2002"
  );
}

/**
 * Records one notification and the channels it should go out on.
 *
 * Returns `duplicate: true` without writing anything when the event has
 * already been notified, so callers can be re-run freely.
 */
export async function raise(
  input: RaiseInput,
  db: Db = getPrisma(),
  now = new Date(),
): Promise<RaiseResult> {
  const user = await db.user.findUnique({
    where: { id: input.userId },
    select: { notificationSettings: true },
  });

  if (!user) return { notificationId: null, channels: [], duplicate: false };

  /*
   * Checked before the insert, not only caught after it.
   *
   * The unique index is the real guarantee and the catch below is still
   * the backstop for two workers racing. But reaching dedupe *through* a
   * constraint violation makes Prisma log `prisma:error` every time, and a
   * digest run that correctly skips two hundred already-sent notifications
   * would print two hundred errors. An operator cannot then tell working
   * dedupe from a broken write. This lookup is one indexed read.
   */
  const already = await db.notification.findUnique({
    where: { dedupeKey: input.dedupeKey },
    select: { id: true },
  });

  if (already) return { notificationId: null, channels: [], duplicate: true };

  const settings = parseSettings(user.notificationSettings);
  const wanted = channelsFor(settings, input.kind, now);

  // Everything the user's preferences rule out is still recorded, as
  // SKIPPED, so the absence is explicable later.
  const channels: NotificationChannel[] =
    wanted.length > 0 ? wanted : ["IN_APP"];

  try {
    const created = await db.notification.create({
      data: {
        userId: input.userId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        href: input.href ?? null,
        opportunityId: input.opportunityId ?? null,
        dedupeKey: input.dedupeKey,
        deliveries: {
          create: channels.map((channel) => ({
            channel,
            // IN_APP is delivered by the act of existing: the row is the
            // notification. Anything else is a network call still to make.
            status:
              wanted.length === 0
                ? ("SKIPPED" as const)
                : channel === "IN_APP"
                  ? ("SENT" as const)
                  : ("PENDING" as const),
            sentAt: channel === "IN_APP" && wanted.length > 0 ? now : null,
          })),
        },
      },
      select: { id: true },
    });

    return {
      notificationId: created.id,
      channels: wanted,
      duplicate: false,
    };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { notificationId: null, channels: [], duplicate: true };
    }
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/*                                 Delivery                                   */
/* -------------------------------------------------------------------------- */

/**
 * Attempts outside this are not retried.
 *
 * Three is enough to ride out a provider blip without a transient failure
 * turning into an unbounded send loop against someone's mail server.
 */
const MAX_ATTEMPTS = Number(process.env.NOTIFICATION_MAX_ATTEMPTS ?? 3);

export interface DeliveryOutcome {
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
}

/**
 * Sends every PENDING delivery that still has attempts left.
 *
 * Each delivery is claimed with a conditional update before the network
 * call, so two workers running this at once cannot both send the same
 * message: the second claim updates zero rows and the delivery is skipped.
 */
export async function deliverPending(
  options: { limit?: number; db?: Db; now?: Date } = {},
): Promise<DeliveryOutcome> {
  const db = options.db ?? getPrisma();
  const now = options.now ?? new Date();
  const limit = options.limit ?? 100;

  const pending = await db.notificationDelivery.findMany({
    where: { status: "PENDING", attempts: { lt: MAX_ATTEMPTS } },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: {
      id: true,
      channel: true,
      attempts: true,
      notification: {
        select: {
          id: true,
          kind: true,
          title: true,
          body: true,
          href: true,
          user: {
            select: {
              id: true,
              email: true,
              name: true,
              notificationSettings: true,
            },
          },
        },
      },
    },
  });

  const outcome: DeliveryOutcome = {
    attempted: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
  };

  for (const delivery of pending) {
    // Claim. `attempts` doubles as the optimistic-concurrency token: the
    // update only matches while the row still shows the count we read.
    const claimed = await db.notificationDelivery.updateMany({
      where: {
        id: delivery.id,
        status: "PENDING",
        attempts: delivery.attempts,
      },
      data: { attempts: delivery.attempts + 1 },
    });

    if (claimed.count === 0) continue;

    outcome.attempted++;

    const user = delivery.notification.user;
    const settings = parseSettings(user.notificationSettings);

    try {
      const result = await send(delivery.channel, {
        email: user.email,
        name: user.name,
        telegramChatId: settings.telegramChatId,
        title: delivery.notification.title,
        body: delivery.notification.body,
        href: delivery.notification.href,
      });

      if (result === "skipped") {
        await db.notificationDelivery.update({
          where: { id: delivery.id },
          data: {
            status: "SKIPPED",
            lastError: "No transport configured for this channel.",
          },
        });
        outcome.skipped++;
        continue;
      }

      await db.notificationDelivery.update({
        where: { id: delivery.id },
        data: { status: "SENT", sentAt: now, lastError: null },
      });
      outcome.sent++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const exhausted = delivery.attempts + 1 >= MAX_ATTEMPTS;

      await db.notificationDelivery.update({
        where: { id: delivery.id },
        data: {
          // Stays PENDING while attempts remain, so the next sweep picks
          // it up. BullMQ's own retry is not relied on for this: a crash
          // between the claim and the write must not lose the delivery.
          status: exhausted ? "FAILED" : "PENDING",
          lastError: message.slice(0, 500),
        },
      });

      if (exhausted) outcome.failed++;

      console.warn(
        `[notifications] ${delivery.channel} delivery ${delivery.id} ` +
          `attempt ${delivery.attempts + 1}/${MAX_ATTEMPTS} failed: ${message}`,
      );
    }
  }

  return outcome;
}

interface SendPayload {
  email: string;
  name: string;
  telegramChatId: string | null;
  title: string;
  body: string;
  href: string | null;
}

/**
 * One channel, one message.
 *
 * Returns "skipped" rather than throwing when the channel has no transport
 * configured — a missing SMTP server is a deployment state, not a failure
 * worth retrying three times and alerting on.
 */
async function send(
  channel: NotificationChannel,
  payload: SendPayload,
): Promise<"sent" | "skipped"> {
  switch (channel) {
    case "IN_APP":
      // Already delivered: the Notification row is the delivery.
      return "sent";

    case "EMAIL": {
      if (!emailDeliveryConfigured()) return "skipped";

      const link = payload.href ? absoluteUrl(payload.href) : null;

      await sendEmail({
        to: payload.email,
        subject: payload.title,
        text: [
          payload.name ? `Hi ${payload.name},` : "Hi,",
          "",
          payload.body,
          ...(link ? ["", link] : []),
          "",
          "—",
          "You are receiving this because you turned on alerts in J*B Finder.",
          `Change what you get here: ${absoluteUrl("/settings")}`,
        ].join("\n"),
      });
      return "sent";
    }

    case "TELEGRAM": {
      if (!payload.telegramChatId) return "skipped";
      const ok = await sendTelegram(payload.telegramChatId, {
        title: payload.title,
        body: payload.body,
        href: payload.href ? absoluteUrl(payload.href) : null,
      });
      return ok ? "sent" : "skipped";
    }
  }
}

/** Links in email have to be absolute, and must not point at localhost. */
export function absoluteUrl(path: string): string {
  const base = (
    process.env.NEXT_PUBLIC_APP_URL ??
    process.env.APP_URL ??
    "http://localhost:3000"
  ).replace(/\/+$/, "");

  return path.startsWith("http") ? path : `${base}${path}`;
}
