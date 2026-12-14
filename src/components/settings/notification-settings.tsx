"use client";

import * as React from "react";
import useSWR from "swr";
import { Bell, Mail, Send } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Card, CardTitle } from "@/components/ui/surface";
import { Input, Select } from "@/components/ui/input";
import { Switch } from "@/components/ui/checkbox";
import { fetcher } from "@/lib/api";
import { useAuth } from "@/hooks/use-auth";

/**
 * Notification preferences, stored on the account.
 *
 * Replaces a browser-local panel whose switches could not affect anything:
 * the jobs that send notifications run in a worker process that has never
 * seen a browser. These write to `User.notificationSettings`, which is what
 * `channelsFor` reads before every send.
 *
 * ## Capability, not just preference
 *
 * The response says what this deployment can actually do. When no SMTP
 * transport is configured the email switch is disabled and says so, rather
 * than offering a toggle that silently changes nothing — a preference that
 * cannot be honoured is worse than an absent one.
 */

type Kind =
  | "NEW_MATCH"
  | "DIGEST"
  | "SAVED_SEARCH"
  | "DEADLINE"
  | "APPLICATION_FOLLOWUP";

interface Settings {
  paused: boolean;
  pausedUntil: string | null;
  channels: { inApp: true; email: boolean; telegram: boolean };
  telegramChatId: string | null;
  kinds: Record<Kind, boolean>;
  digest: "DAILY" | "WEEKLY" | "OFF";
  deadlineLeadDays: number[];
  followUpAfterDays: number;
}

interface Response {
  settings: Settings;
  capabilities: {
    emailDelivers: boolean;
    telegramConfigured: boolean;
    emailableKinds: Kind[];
  };
}

const KIND_ROWS: { key: Kind; label: string; hint: string }[] = [
  {
    key: "NEW_MATCH",
    label: "New matches",
    hint: "When a newly ingested listing lines up with your profile. In-app only — these arrive by email inside the digest.",
  },
  {
    key: "DIGEST",
    label: "Digest",
    hint: "The roll-up of new matches and anything of yours closing soon.",
  },
  {
    key: "SAVED_SEARCH",
    label: "Saved search results",
    hint: "New results for a search you saved, at the frequency you set on it.",
  },
  {
    key: "DEADLINE",
    label: "Deadline reminders",
    hint: "Before something you saved or applied to closes. Only when the employer stated a deadline.",
  },
  {
    key: "APPLICATION_FOLLOWUP",
    label: "Application follow-ups",
    hint: "When an application has sat in one stage without an update.",
  },
];

const KEY = "/api/me/notifications/settings";

export function NotificationSettingsCard() {
  const { isSignedIn } = useAuth();
  const { data, mutate } = useSWR<Response>(isSignedIn ? KEY : null, fetcher, {
    revalidateOnFocus: false,
  });
  const { toast } = useToast();
  const [saving, setSaving] = React.useState(false);

  const settings = data?.settings;
  const caps = data?.capabilities;

  const save = React.useCallback(
    async (patch: Record<string, unknown>) => {
      setSaving(true);
      try {
        const response = await fetch(KEY, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!response.ok) throw new Error("Could not save.");
        await mutate();
      } catch (e) {
        toast(
          "Could not save",
          e instanceof Error ? e.message : "Please try again.",
        );
      } finally {
        setSaving(false);
      }
    },
    [mutate, toast],
  );

  if (!isSignedIn) {
    return (
      <Card>
        <CardTitle icon={Bell}>Notifications</CardTitle>
        <p className="mt-2 text-[13px] text-muted">
          Sign in to choose what you are told about.
        </p>
      </Card>
    );
  }

  if (!settings || !caps) {
    return (
      <Card>
        <CardTitle icon={Bell}>Notifications</CardTitle>
        <p className="mt-2 text-[13px] text-muted">Loading…</p>
      </Card>
    );
  }

  return (
    <Card>
      <CardTitle icon={Bell}>Notifications</CardTitle>

      <p className="mt-2 text-[13px] leading-relaxed text-muted">
        These are stored on your account and are read by the jobs that
        actually send. Preferences save immediately.
      </p>

      {/* --- pause ---------------------------------------------------- */}
      <div className="mt-4 flex items-start justify-between gap-4 rounded-xl border border-line bg-foreground/[0.02] p-3">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-foreground">
            Pause everything
          </p>
          <p className="mt-0.5 text-[12px] leading-snug text-muted-2">
            Nothing is delivered on any channel while this is on. Your saved
            searches keep running, so nothing is lost — you just are not
            interrupted.
          </p>
        </div>
        <Switch
          checked={settings.paused}
          disabled={saving}
          onCheckedChange={(v: boolean) => void save({ paused: v })}
          aria-label="Pause all notifications"
          className="mt-0.5"
        />
      </div>

      {/* --- channels ------------------------------------------------- */}
      <p className="mt-5 text-[12px] font-semibold uppercase tracking-wide text-muted-2">
        Channels
      </p>

      <div className="mt-2 space-y-1">
        <div className="flex items-start justify-between gap-4 rounded-xl p-2.5">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium text-foreground">In app</p>
            <p className="mt-0.5 text-[12px] text-muted-2">
              Always on. The list in the bell menu is the record of what was
              decided, including things that were not sent anywhere else.
            </p>
          </div>
          <Switch checked disabled aria-label="In app" className="mt-0.5" />
        </div>

        <div className="flex items-start justify-between gap-4 rounded-xl p-2.5">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[13.5px] font-medium text-foreground">
              <Mail className="size-3.5" />
              Email
            </p>
            <p className="mt-0.5 text-[12px] leading-snug text-muted-2">
              {caps.emailDelivers
                ? "Digests, saved searches, deadlines and follow-ups. Individual matches are never emailed one at a time."
                : "No mail server is configured on this deployment, so nothing can be emailed yet. The switch is disabled rather than pretending."}
            </p>
          </div>
          <Switch
            checked={settings.channels.email && caps.emailDelivers}
            disabled={saving || !caps.emailDelivers}
            onCheckedChange={(v: boolean) => void save({ channels: { email: v } })}
            aria-label="Email"
            className="mt-0.5"
          />
        </div>

        <div className="flex items-start justify-between gap-4 rounded-xl p-2.5">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[13.5px] font-medium text-foreground">
              <Send className="size-3.5" />
              Telegram
            </p>
            <p className="mt-0.5 text-[12px] leading-snug text-muted-2">
              {caps.telegramConfigured
                ? "Message @BotFather's bot once, then paste your chat id below."
                : "No Telegram bot is configured on this deployment."}
            </p>
          </div>
          <Switch
            checked={settings.channels.telegram}
            disabled={saving || !caps.telegramConfigured}
            onCheckedChange={(v: boolean) => void save({ channels: { telegram: v } })}
            aria-label="Telegram"
            className="mt-0.5"
          />
        </div>

        {settings.channels.telegram && caps.telegramConfigured && (
          <div className="px-2.5 pb-2">
            <Input
              defaultValue={settings.telegramChatId ?? ""}
              placeholder="Telegram chat id (digits only)"
              onBlur={(e) =>
                void save({ telegramChatId: e.currentTarget.value.trim() })
              }
            />
          </div>
        )}
      </div>

      {/* --- what ----------------------------------------------------- */}
      <p className="mt-5 text-[12px] font-semibold uppercase tracking-wide text-muted-2">
        What to tell me about
      </p>

      <div className="mt-2 space-y-1">
        {KIND_ROWS.map((row) => (
          <div
            key={row.key}
            className="flex items-start justify-between gap-4 rounded-xl p-2.5 transition-colors hover:bg-foreground/[0.03]"
          >
            <div className="min-w-0">
              <p className="text-[13.5px] font-medium text-foreground">
                {row.label}
              </p>
              <p className="mt-0.5 text-[12px] leading-snug text-muted-2">
                {row.hint}
              </p>
            </div>
            <Switch
              checked={settings.kinds[row.key]}
              disabled={saving}
              onCheckedChange={(v: boolean) => void save({ kinds: { [row.key]: v } })}
              aria-label={row.label}
              className="mt-0.5"
            />
          </div>
        ))}
      </div>

      {/* --- cadence -------------------------------------------------- */}
      <p className="mt-5 text-[12px] font-semibold uppercase tracking-wide text-muted-2">
        How often
      </p>

      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-[12.5px] text-muted">Digest</span>
          <Select
            className="mt-1"
            value={settings.digest}
            disabled={saving}
            onChange={(e) => void save({ digest: e.currentTarget.value })}
          >
            <option value="DAILY">Daily</option>
            <option value="WEEKLY">Weekly</option>
            <option value="OFF">Never</option>
          </Select>
        </label>

        <label className="block">
          <span className="text-[12.5px] text-muted">Deadline reminders</span>
          <Select
            className="mt-1"
            value={settings.deadlineLeadDays.join(",")}
            disabled={saving}
            onChange={(e) =>
              void save({
                deadlineLeadDays: e.currentTarget.value
                  ? e.currentTarget.value.split(",").map(Number)
                  : [],
              })
            }
          >
            <option value="7,3,1">7, 3 and 1 day before</option>
            <option value="3,1">3 and 1 day before</option>
            <option value="1">1 day before</option>
            <option value="">Off</option>
          </Select>
        </label>

        <label className="block">
          <span className="text-[12.5px] text-muted">
            Nudge stale applications after
          </span>
          <Select
            className="mt-1"
            value={String(settings.followUpAfterDays)}
            disabled={saving}
            onChange={(e) =>
              void save({ followUpAfterDays: Number(e.currentTarget.value) })
            }
          >
            <option value="7">1 week</option>
            <option value="14">2 weeks</option>
            <option value="30">1 month</option>
            <option value="0">Never</option>
          </Select>
        </label>
      </div>
    </Card>
  );
}
