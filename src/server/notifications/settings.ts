import "server-only";

import type { NotificationChannel, NotificationKind } from "@prisma/client";

/**
 * Notification preferences.
 *
 * These live in the `User.notificationSettings` JSON column, which already
 * existed and was read by nothing. Using it rather than adding columns keeps
 * the preference set cheap to extend — every addition here is a default, not
 * a migration — and the number of users is small enough that no query ever
 * needs to filter on one in SQL.
 *
 * ## The rules this file exists to enforce
 *
 * **Null means defaults, not silence.** A user who has never opened settings
 * has `notificationSettings = null`. Reading that as "everything off" would
 * mean the feature does nothing for everyone who has not configured it;
 * reading it as "everything on" would mail people who never asked. The
 * defaults below are the middle: in-app for everything, email only for the
 * things a person would want to be interrupted for, and a daily digest
 * rather than a message per match.
 *
 * **An unknown key is dropped, not merged.** Settings are user-supplied JSON
 * and go straight back into the database, so anything not named here is
 * discarded on write. Otherwise the column becomes a place to store
 * arbitrary data on another user's behalf.
 */

export type DigestFrequency = "DAILY" | "WEEKLY" | "OFF";

export interface NotificationSettings {
  /** Master switch. When paused, nothing is delivered on any channel. */
  paused: boolean;
  /**
   * Pause with an end date, for "I'm in exams until the 20th". Null means
   * `paused` alone decides.
   */
  pausedUntil: string | null;

  channels: {
    /** Always true. The in-app list is the record of what was decided. */
    inApp: true;
    email: boolean;
    telegram: boolean;
  };

  /** Chat id, set by the user. Null disables Telegram regardless of the flag. */
  telegramChatId: string | null;

  kinds: Record<NotificationKind, boolean>;

  /** How often the roll-up goes out. OFF still allows instant kinds. */
  digest: DigestFrequency;

  /**
   * Days of notice before a deadline. Multiple values mean multiple
   * reminders; each one dedupes on its own day, so changing this never
   * re-sends a reminder already given.
   */
  deadlineLeadDays: number[];

  /**
   * Days an application may sit in one stage before a nudge. 0 disables
   * follow-up reminders.
   */
  followUpAfterDays: number;
}

export const DEFAULT_SETTINGS: NotificationSettings = {
  paused: false,
  pausedUntil: null,
  channels: { inApp: true, email: true, telegram: false },
  telegramChatId: null,
  kinds: {
    NEW_MATCH: true,
    DIGEST: true,
    SAVED_SEARCH: true,
    DEADLINE: true,
    APPLICATION_FOLLOWUP: true,
  },
  digest: "DAILY",
  deadlineLeadDays: [3, 1],
  followUpAfterDays: 14,
};

/**
 * Email is deliberately not sent for every individual match.
 *
 * A match is a frequent event — ingestion runs hourly — and one email per
 * match is how a useful product becomes a spam folder. New matches go
 * in-app immediately and reach the inbox through the digest. The kinds
 * below are the ones that are rare and time-critical enough to be worth an
 * interruption.
 */
const EMAIL_KINDS = new Set<NotificationKind>([
  "DIGEST",
  "SAVED_SEARCH",
  "DEADLINE",
  "APPLICATION_FOLLOWUP",
]);

const ALL_KINDS: NotificationKind[] = [
  "NEW_MATCH",
  "DIGEST",
  "SAVED_SEARCH",
  "DEADLINE",
  "APPLICATION_FOLLOWUP",
];

/* -------------------------------------------------------------------------- */
/*                                  Parsing                                   */
/* -------------------------------------------------------------------------- */

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Clamped and de-duplicated; a lead day outside 0–60 is nonsense. */
function asLeadDays(value: unknown, fallback: number[]): number[] {
  if (!Array.isArray(value)) return fallback;
  const days = [
    ...new Set(
      value
        .map((d) => Math.trunc(Number(d)))
        .filter((d) => Number.isFinite(d) && d >= 0 && d <= 60),
    ),
  ].sort((a, b) => b - a);
  return days.length > 0 ? days : fallback;
}

function asIsoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/**
 * Telegram chat ids are numeric, optionally negative for groups. Accepting
 * anything else would hand an attacker a free field in an outbound URL.
 */
function asChatId(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value).trim();
  return /^-?\d{1,32}$/.test(raw) ? raw : null;
}

/** Reads the stored column into a complete, trusted settings object. */
export function parseSettings(stored: unknown): NotificationSettings {
  const raw = asRecord(stored);
  const channels = asRecord(raw.channels);
  const kinds = asRecord(raw.kinds);

  const digest = raw.digest;

  return {
    paused: asBool(raw.paused, DEFAULT_SETTINGS.paused),
    pausedUntil: asIsoOrNull(raw.pausedUntil),
    channels: {
      inApp: true,
      email: asBool(channels.email, DEFAULT_SETTINGS.channels.email),
      telegram: asBool(channels.telegram, DEFAULT_SETTINGS.channels.telegram),
    },
    telegramChatId: asChatId(raw.telegramChatId),
    kinds: Object.fromEntries(
      ALL_KINDS.map((kind) => [
        kind,
        asBool(kinds[kind], DEFAULT_SETTINGS.kinds[kind]),
      ]),
    ) as Record<NotificationKind, boolean>,
    digest:
      digest === "DAILY" || digest === "WEEKLY" || digest === "OFF"
        ? digest
        : DEFAULT_SETTINGS.digest,
    deadlineLeadDays: asLeadDays(
      raw.deadlineLeadDays,
      DEFAULT_SETTINGS.deadlineLeadDays,
    ),
    followUpAfterDays: (() => {
      const n = Math.trunc(Number(raw.followUpAfterDays));
      return Number.isFinite(n) && n >= 0 && n <= 365
        ? n
        : DEFAULT_SETTINGS.followUpAfterDays;
    })(),
  };
}

/**
 * Applies a partial update from the client.
 *
 * Goes through `parseSettings` on the way out, so an update can only ever
 * produce a valid object and unknown keys cannot survive a round trip.
 */
export function mergeSettings(
  current: NotificationSettings,
  patch: unknown,
): NotificationSettings {
  const raw = asRecord(patch);
  const channels = asRecord(raw.channels);
  const kinds = asRecord(raw.kinds);

  return parseSettings({
    ...current,
    ...raw,
    channels: { ...current.channels, ...channels },
    kinds: { ...current.kinds, ...kinds },
    telegramChatId:
      "telegramChatId" in raw ? raw.telegramChatId : current.telegramChatId,
    pausedUntil: "pausedUntil" in raw ? raw.pausedUntil : current.pausedUntil,
  });
}

/* -------------------------------------------------------------------------- */
/*                                 Decisions                                  */
/* -------------------------------------------------------------------------- */

/** True when a timed pause is still in force. */
export function isPaused(
  settings: NotificationSettings,
  now = new Date(),
): boolean {
  if (settings.paused) return true;
  if (!settings.pausedUntil) return false;
  return new Date(settings.pausedUntil).getTime() > now.getTime();
}

/**
 * Which channels may carry this kind, for this user, right now.
 *
 * Returns `[]` when nothing may be sent — the caller still records the
 * notification, marking each channel SKIPPED, so "why did I not get this?"
 * has an answer in the database rather than in someone's memory.
 */
export function channelsFor(
  settings: NotificationSettings,
  kind: NotificationKind,
  now = new Date(),
): NotificationChannel[] {
  if (isPaused(settings, now)) return [];
  if (!settings.kinds[kind]) return [];

  const out: NotificationChannel[] = ["IN_APP"];

  if (settings.channels.email && EMAIL_KINDS.has(kind)) out.push("EMAIL");
  if (settings.channels.telegram && settings.telegramChatId) {
    out.push("TELEGRAM");
  }

  return out;
}

/** The kinds that are allowed to reach an inbox at all, for the settings UI. */
export function emailableKinds(): NotificationKind[] {
  return [...EMAIL_KINDS];
}
