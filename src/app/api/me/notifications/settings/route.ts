import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";

import { emailDeliveryConfigured } from "@/server/auth/email";
import { getPrisma } from "@/server/db";
import { enforceRateLimit } from "@/server/net/rate-limit";
import {
  emailableKinds,
  mergeSettings,
  parseSettings,
} from "@/server/notifications/settings";
import { telegramConfigured } from "@/server/notifications/telegram";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * Notification preferences.
 *
 * The response carries not only what the user chose but what this
 * deployment can actually do: `emailDelivers` is false when no SMTP server
 * is configured, and the UI says "email is not set up on this server"
 * rather than showing a switch that silently does nothing. A preference
 * toggle that cannot be honoured is worse than an absent one.
 */

export async function GET() {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const user = await getPrisma().user.findUnique({
    where: { id: guard.user.id },
    select: { notificationSettings: true },
  });

  return NextResponse.json({
    settings: parseSettings(user?.notificationSettings),
    /** What the server can deliver, regardless of preference. */
    capabilities: {
      emailDelivers: emailDeliveryConfigured(),
      telegramConfigured: telegramConfigured(),
      /** Kinds that are allowed to reach an inbox at all. */
      emailableKinds: emailableKinds(),
    },
  });
}

export async function PATCH(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const patch = await request.json().catch(() => ({}));

  const db = getPrisma();

  const user = await db.user.findUnique({
    where: { id: guard.user.id },
    select: { notificationSettings: true },
  });

  // Merged through the parser, so unknown keys are dropped and the stored
  // JSON can only ever be a valid settings object.
  const next = mergeSettings(parseSettings(user?.notificationSettings), patch);

  await db.user.update({
    where: { id: guard.user.id },
    // Cast because Prisma's Json input type demands an index signature and
    // `NotificationSettings` is a closed interface on purpose — the
    // closedness is what keeps unknown keys out of this column.
    data: { notificationSettings: next as unknown as Prisma.InputJsonObject },
  });

  return NextResponse.json({ settings: next });
}
