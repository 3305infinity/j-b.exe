"use client";

import * as React from "react";
import { VerifyEmailBanner } from "@/components/auth/verify-banner";
import { ProfileCompletionCard } from "@/components/profile/completion-card";
import { AlertTriangle, Check, Plus, RotateCcw, Save, User, X } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import {
  Avatar,
  Card,
  CardTitle,
  EmptyState,
  PageHeader,
} from "@/components/ui/surface";
import { useResetOnChange } from "@/hooks/use-debounced-field";
import { useProfile } from "@/hooks/use-profile";
import type { UserProfile } from "@/lib/api";
import { toDbEnum } from "@/lib/enums";
import {
  BRANCHES,
  DEGREES,
  GRAD_BATCHES,
  MODES,
  ROLE_CATEGORIES,
  SKILLS,
  STIPEND_MAX,
  TYPES,
} from "@/lib/taxonomy";
import { cn, formatInr } from "@/lib/utils";

/**
 * The visitor's profile.
 *
 * Unset fields stay null all the way to the database. That matters most for
 * `gradYear`: the eligibility engine treats a missing graduation year as
 * insufficient information rather than a pass, so defaulting it to a number
 * here would quietly tell people they qualify for batches they do not.
 */
export function ProfileView() {
  const { profile, updateProfile, clearProfile, isLoading, error } =
    useProfile();
  const { toast } = useToast();

  const [draft, setDraft] = React.useState<UserProfile>(profile);
  const [saving, setSaving] = React.useState(false);

  // Re-sync when the server copy changes (first load, reset, another tab).
  const serverKey = JSON.stringify(profile);
  useResetOnChange(serverKey, () => setDraft(profile));

  const dirty = JSON.stringify(draft) !== serverKey;

  const set = <K extends keyof UserProfile>(key: K, value: UserProfile[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  /** Empty text means "not set", which is null — not an empty string. */
  const setText = (key: keyof UserProfile, value: string) =>
    set(key, (value.trim() === "" ? null : value) as never);

  const toggleIn = (arr: string[], value: string): string[] =>
    arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];

  async function save() {
    setSaving(true);
    try {
      await updateProfile(draft);
      toast("Profile saved", "Stored against this browser's session.");
    } catch (e) {
      toast(
        "Could not save your profile",
        e instanceof Error ? e.message : "Please try again.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function onClear() {
    try {
      await clearProfile();
      toast("Profile cleared", "All fields are back to empty.");
    } catch (e) {
      toast(
        "Could not clear your profile",
        e instanceof Error ? e.message : "Please try again.",
      );
    }
  }

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader icon={User} title="Profile" />
        <EmptyState
          icon={AlertTriangle}
          title="Could not load your profile"
          description={error.message}
        />
      </div>
    );
  }

  return (
    <div className={cn("space-y-6", isLoading && "opacity-60")}>
      <VerifyEmailBanner />

      <PageHeader
        icon={User}
        title="Profile"
        description="Your details and what you want to see."
        action={
          <div className="flex gap-2">
            {dirty && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDraft(profile)}
              >
                Discard
              </Button>
            )}
            <Button size="sm" onClick={save} disabled={!dirty || saving}>
              <Save />
              {saving ? "Saving…" : dirty ? "Save changes" : "Saved"}
            </Button>
          </div>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          {/* Identity */}
          <Card>
            <CardTitle>Basics</CardTitle>

            <div className="mt-4 flex items-center gap-4">
              <Avatar
                name={draft.name || "New user"}
                className="size-14 text-[18px]"
              />
              <p className="text-[12.5px] leading-relaxed text-muted-2">
                Avatars are generated from your initials — no upload in this
                build.
              </p>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div>
                <Label className="mb-1.5" htmlFor="p-name">
                  Full name
                </Label>
                <Input
                  id="p-name"
                  value={draft.name}
                  onChange={(e) => set("name", e.target.value)}
                />
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-email">
                  Email
                </Label>
                {/* Read-only: the address is the account identifier and is
                    changed through the auth layer, not a profile form. */}
                <Input
                  id="p-email"
                  type="email"
                  value={draft.email}
                  readOnly
                  disabled
                  className="opacity-70"
                />
                <p className="mt-1.5 text-[11px] text-muted-2">
                  {draft.emailVerified
                    ? "Confirmed."
                    : "Not confirmed yet — see the banner above."}
                </p>
              </div>
              <div className="sm:col-span-2">
                <Label className="mb-1.5" htmlFor="p-headline">
                  Headline
                </Label>
                <Input
                  id="p-headline"
                  value={draft.headline ?? ""}
                  onChange={(e) => setText("headline", e.target.value)}
                  placeholder="Final-year CSE · Frontend & systems"
                />
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-location">
                  Location
                </Label>
                <Input
                  id="p-location"
                  value={draft.location ?? ""}
                  onChange={(e) => setText("location", e.target.value)}
                />
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-college">
                  College
                </Label>
                <Input
                  id="p-college"
                  value={draft.college ?? ""}
                  onChange={(e) => setText("college", e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <Label className="mb-1.5" htmlFor="p-bio">
                  Bio
                </Label>
                <Textarea
                  id="p-bio"
                  rows={4}
                  value={draft.bio ?? ""}
                  onChange={(e) => setText("bio", e.target.value)}
                />
              </div>
            </div>
          </Card>

          {/* Education */}
          <Card>
            <CardTitle>Education</CardTitle>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <div>
                <Label className="mb-1.5" htmlFor="p-grad">
                  Graduation year
                </Label>
                <Select
                  id="p-grad"
                  value={draft.gradYear ?? ""}
                  onChange={(e) =>
                    set(
                      "gradYear",
                      e.target.value ? Number(e.target.value) : null,
                    )
                  }
                >
                  <option value="">Not set</option>
                  {GRAD_BATCHES.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </Select>
                <p className="mt-1.5 text-[11px] text-muted-2">
                  Left unset, batch requirements show as &ldquo;can&rsquo;t
                  tell&rdquo; rather than passing.
                </p>
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-degree">
                  Degree
                </Label>
                <Select
                  id="p-degree"
                  value={draft.degree ?? ""}
                  onChange={(e) => setText("degree", e.target.value)}
                >
                  <option value="">Not set</option>
                  {DEGREES.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-branch">
                  Branch
                </Label>
                <Select
                  id="p-branch"
                  value={draft.branch ?? ""}
                  onChange={(e) => setText("branch", e.target.value)}
                >
                  <option value="">Not set</option>
                  {BRANCHES.filter((b) => b !== "Any").map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            {/*
              Academic record. Both are optional and both stay null when
              blank — the eligibility engine reads a missing CGPA as "cannot
              check", never as 0.0, which would fail every stated minimum.
            */}
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <Label className="mb-1.5" htmlFor="p-cgpa">
                  CGPA <span className="text-muted-2">(optional)</span>
                </Label>
                <Input
                  id="p-cgpa"
                  type="number"
                  min={0}
                  max={10}
                  step={0.01}
                  value={draft.cgpa ?? ""}
                  onChange={(e) =>
                    set("cgpa", e.target.value ? Number(e.target.value) : null)
                  }
                  placeholder="Not set"
                />
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-backlogs">
                  Active backlogs{" "}
                  <span className="text-muted-2">(optional)</span>
                </Label>
                <Input
                  id="p-backlogs"
                  type="number"
                  min={0}
                  max={50}
                  value={draft.backlogs ?? ""}
                  onChange={(e) =>
                    set(
                      "backlogs",
                      e.target.value ? Number(e.target.value) : null,
                    )
                  }
                  placeholder="Not set"
                />
              </div>
            </div>

            <p className="mt-3 text-[11.5px] leading-relaxed text-muted-2">
              Anything left blank shows as &ldquo;can&rsquo;t check&rdquo; on
              jobs that require it, rather than a pass or a rejection.
            </p>
          </Card>

          {/* Skills */}
          <Card>
            <CardTitle>
              Skills
              <span className="ml-2 text-[12px] font-normal text-muted-2">
                {draft.skills.length} selected
              </span>
            </CardTitle>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {SKILLS.map((s) => {
                const active = draft.skills.includes(s);
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => set("skills", toggleIn(draft.skills, s))}
                    aria-pressed={active}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[12px] transition-colors",
                      active
                        ? "border-brand/50 bg-brand/20 text-foreground"
                        : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                    )}
                  >
                    {active ? (
                      <Check className="size-3" />
                    ) : (
                      <Plus className="size-3" />
                    )}
                    {s}
                  </button>
                );
              })}
            </div>
          </Card>

          {/* Links */}
          <Card>
            <CardTitle>Links</CardTitle>
            <div className="mt-4 space-y-2.5">
              {draft.links.map((link, i) => (
                <div key={i} className="flex gap-2">
                  <Input
                    value={link.label}
                    onChange={(e) =>
                      set(
                        "links",
                        draft.links.map((l, j) =>
                          j === i ? { ...l, label: e.target.value } : l,
                        ),
                      )
                    }
                    placeholder="Label"
                    className="w-[140px] shrink-0"
                    aria-label={`Link ${i + 1} label`}
                  />
                  <Input
                    value={link.url}
                    onChange={(e) =>
                      set(
                        "links",
                        draft.links.map((l, j) =>
                          j === i ? { ...l, url: e.target.value } : l,
                        ),
                      )
                    }
                    placeholder="https://"
                    aria-label={`Link ${i + 1} URL`}
                  />
                  <button
                    type="button"
                    onClick={() =>
                      set(
                        "links",
                        draft.links.filter((_, j) => j !== i),
                      )
                    }
                    aria-label={`Remove link ${i + 1}`}
                    className="shrink-0 rounded-lg border border-line px-2.5 text-muted-2 transition-colors hover:text-foreground"
                  >
                    <X className="size-4" />
                  </button>
                </div>
              ))}

              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  set("links", [...draft.links, { label: "", url: "" }])
                }
              >
                <Plus />
                Add link
              </Button>
            </div>
          </Card>
        </div>

        {/* Preferences */}
        <aside className="space-y-5">
          <ProfileCompletionCard />

          <Card>
            <CardTitle>What you&apos;re looking for</CardTitle>

            <Label className="mb-2 mt-4 text-muted-2">Opportunity types</Label>
            <div className="flex flex-wrap gap-1.5">
              {TYPES.map((t) => {
                const value = toDbEnum(t.type);
                const active = draft.preferredTypes.includes(value);
                return (
                  <button
                    key={t.type}
                    type="button"
                    onClick={() =>
                      set(
                        "preferredTypes",
                        toggleIn(draft.preferredTypes, value),
                      )
                    }
                    aria-pressed={active}
                    className={cn(
                      "rounded-md border px-2 py-1 text-[11.5px] transition-colors",
                      active
                        ? "border-brand/50 bg-brand/20 text-foreground"
                        : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                    )}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            <Label className="mb-2 mt-5 text-muted-2">Work mode</Label>
            <div className="flex flex-wrap gap-1.5">
              {MODES.map((m) => {
                const value = toDbEnum(m.value);
                const active = draft.preferredModes.includes(value);
                return (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() =>
                      set(
                        "preferredModes",
                        toggleIn(draft.preferredModes, value),
                      )
                    }
                    aria-pressed={active}
                    className={cn(
                      "rounded-md border px-2.5 py-1 text-[11.5px] transition-colors",
                      active
                        ? "border-brand/50 bg-brand/20 text-foreground"
                        : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                    )}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>

            <Label className="mb-2 mt-5 text-muted-2">Role categories</Label>
            <div className="flex flex-wrap gap-1.5">
              {ROLE_CATEGORIES.map((r) => {
                const value = toDbEnum(r.value);
                const active = draft.preferredRoles.includes(value);
                return (
                  <button
                    key={r.value}
                    type="button"
                    onClick={() =>
                      set(
                        "preferredRoles",
                        toggleIn(draft.preferredRoles, value),
                      )
                    }
                    aria-pressed={active}
                    className={cn(
                      "rounded-md border px-2 py-1 text-[11.5px] transition-colors",
                      active
                        ? "border-brand/50 bg-brand/20 text-foreground"
                        : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                    )}
                  >
                    {r.label}
                  </button>
                );
              })}
            </div>

            <Label className="mb-1.5 mt-5" htmlFor="p-locations">
              Preferred locations
            </Label>
            <Input
              id="p-locations"
              value={draft.preferredLocations.join(", ")}
              onChange={(e) =>
                set(
                  "preferredLocations",
                  e.target.value
                    .split(",")
                    .map((v) => v.trim())
                    .filter(Boolean),
                )
              }
              placeholder="Bengaluru, Remote"
            />

            <Label className="mb-1.5 mt-5" htmlFor="p-expected">
              Expected stipend, per month{" "}
              <span className="text-muted-2">(optional)</span>
            </Label>
            <Input
              id="p-expected"
              type="number"
              min={0}
              step={5000}
              value={draft.expectedStipend ?? ""}
              onChange={(e) =>
                set(
                  "expectedStipend",
                  e.target.value ? Number(e.target.value) : null,
                )
              }
              placeholder="Not set"
            />

            <Label className="mb-1.5 mt-5" htmlFor="p-stipend">
              Minimum stipend — {formatInr(draft.minStipend)}/mo
            </Label>
            <input
              id="p-stipend"
              type="range"
              min={0}
              max={STIPEND_MAX}
              step={5000}
              value={draft.minStipend}
              onChange={(e) => set("minStipend", Number(e.target.value))}
              className="w-full accent-[var(--brand)]"
            />
            <p className="mt-2 text-[11px] text-muted-2">
              A preference, not a filter. Discover still shows everything until
              you set the stipend filter there.
            </p>
          </Card>

          <Card>
            <CardTitle>Your data</CardTitle>
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
              This profile is stored on the server against an anonymous session
              cookie. There is no login yet, so it is not protected by a
              password — clearing site data detaches it for good.
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4 w-full"
              onClick={onClear}
            >
              <RotateCcw />
              Clear profile
            </Button>
          </Card>
        </aside>
      </div>
    </div>
  );
}
