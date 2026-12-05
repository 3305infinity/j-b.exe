"use client";

import * as React from "react";
import {
  AlertTriangle,
  Bell,
  Database,
  Monitor,
  Moon,
  Palette,
  Settings as SettingsIcon,
  Sun,
  Trash2,
} from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/checkbox";
import { Card, CardTitle, PageHeader } from "@/components/ui/surface";
import { useApplications } from "@/hooks/use-applications";
import { useNotifications } from "@/hooks/use-notifications";
import { useNotificationSettings, useProfile } from "@/hooks/use-profile";
import { useSaved } from "@/hooks/use-saved";
import { useTheme } from "@/hooks/use-theme";
import type { NotificationSettings } from "@/lib/types";
import { cn } from "@/lib/utils";

const NOTIFICATION_ROWS: {
  key: keyof NotificationSettings;
  label: string;
  hint: string;
}[] = [
  {
    key: "deadlineReminders",
    label: "Deadline reminders",
    hint: "A nudge three days before anything on your shortlist closes.",
  },
  {
    key: "newMatches",
    label: "New matches",
    hint: "When fresh listings fit your skills, batch and preferences.",
  },
  {
    key: "applicationUpdates",
    label: "Application updates",
    hint: "Stage changes and follow-up reminders from your board.",
  },
  {
    key: "weeklyWrapped",
    label: "Weekly Wrapped",
    hint: "Your Sunday recap of applications, saves and interviews.",
  },
  {
    key: "productNews",
    label: "Product news",
    hint: "Occasional updates about new features. Genuinely occasional.",
  },
];

export function SettingsView() {
  const { theme, setTheme } = useTheme();
  const { settings, toggle, resetSettings } = useNotificationSettings();
  const { clearSaved, count: savedCount } = useSaved();
  const { applications, clearBoard } = useApplications();
  const { clearProfile, hasProfile } = useProfile();
  const { clearNotifications } = useNotifications();
  const { toast } = useToast();

  const [confirming, setConfirming] = React.useState(false);

  function resetEverything() {
    clearSaved();
    clearBoard();
    clearProfile();
    resetSettings();
    clearNotifications();
    setConfirming(false);
    toast(
      "Everything cleared",
      "Saved items, board, profile and notification preferences are back to empty.",
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={SettingsIcon}
        title="Settings"
        description="Appearance, notifications and your locally stored data."
      />

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Appearance */}
        <Card>
          <CardTitle icon={Palette}>Appearance</CardTitle>
          <p className="mt-2 text-[13px] text-muted">
            Dark is the default. Light mode works, though the product was
            designed dark-first.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-2">
            {(
              [
                { value: "dark", label: "Dark", icon: Moon },
                { value: "light", label: "Light", icon: Sun },
              ] as const
            ).map((option) => {
              const Icon = option.icon;
              const active = theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setTheme(option.value)}
                  aria-pressed={active}
                  className={cn(
                    "flex items-center gap-2.5 rounded-xl border p-3 text-[13.5px] font-medium transition-colors",
                    active
                      ? "border-brand/50 bg-brand/[0.12] text-foreground"
                      : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                  )}
                >
                  <Icon className="size-4" />
                  {option.label}
                </button>
              );
            })}
          </div>

          <p className="mt-3 flex items-start gap-2 text-[12px] text-muted-2">
            <Monitor className="mt-0.5 size-3.5 shrink-0" />
            System-preference following isn&apos;t wired up yet — the choice
            above is remembered explicitly.
          </p>
        </Card>

        {/* Notifications */}
        <Card>
          <CardTitle icon={Bell}>Notifications</CardTitle>
          <p className="mt-2 text-[13px] text-muted">
            Preferences save immediately. Nothing is actually delivered in this
            build — there is no mail or push service connected.
          </p>

          <div className="mt-4 space-y-1">
            {NOTIFICATION_ROWS.map((row) => (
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
                  checked={settings[row.key]}
                  onCheckedChange={() => toggle(row.key)}
                  aria-label={row.label}
                  className="mt-0.5"
                />
              </div>
            ))}
          </div>
        </Card>

        {/* Data */}
        <Card className="lg:col-span-2">
          <CardTitle icon={Database}>Your data</CardTitle>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">
            Your shortlist, application board and profile are stored on the
            server against an anonymous session cookie. There is no sign-in
            yet, so nothing here is password-protected, and clearing this
            browser&apos;s cookies detaches the data for good. Notification
            preferences stay in this browser.
          </p>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-line bg-foreground/[0.02] p-3.5">
              <p className="text-[11.5px] text-muted-2">Saved opportunities</p>
              <p className="mt-1 text-[20px] font-bold text-foreground">
                {savedCount}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-foreground/[0.02] p-3.5">
              <p className="text-[11.5px] text-muted-2">Tracked applications</p>
              <p className="mt-1 text-[20px] font-bold text-foreground">
                {applications.length}
              </p>
            </div>
            <div className="rounded-xl border border-line bg-foreground/[0.02] p-3.5">
              <p className="text-[11.5px] text-muted-2">Profile</p>
              <p className="mt-1 text-[20px] font-bold text-foreground">
                {hasProfile ? "Set" : "Empty"}
              </p>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                clearSaved();
                toast("Shortlist cleared", "All saved opportunities removed.");
              }}
            >
              Clear saved
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                clearBoard();
                toast("Board cleared", "All tracked applications removed.");
              }}
            >
              Clear board
            </Button>
          </div>

          {/* Destructive */}
          <div className="mt-5 rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-4">
            <p className="flex items-center gap-2 text-[13.5px] font-semibold text-rose-300">
              <AlertTriangle className="size-4" />
              Reset everything
            </p>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
              Clears saved items, your board, profile edits, notification
              preferences and read state. This cannot be undone.
            </p>

            {confirming ? (
              <div className="mt-3.5 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  className="bg-rose-600 from-rose-500 to-rose-600 shadow-none"
                  onClick={resetEverything}
                >
                  <Trash2 />
                  Yes, reset everything
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                className="mt-3.5"
                onClick={() => setConfirming(true)}
              >
                <Trash2 />
                Reset everything
              </Button>
            )}
          </div>
        </Card>
      </div>

      <p className="text-[12px] leading-relaxed text-muted-2">
        No account system yet — a session cookie stands in for sign-in, which
        means your data is tied to this browser rather than to you. Listings
        come from public job boards and link back to the original postings.
      </p>
    </div>
  );
}
