"use client";

import * as React from "react";
import { Check, Plus, RotateCcw, Save, User, X } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { Avatar, Card, CardTitle, PageHeader } from "@/components/ui/surface";
import { useResetOnChange } from "@/hooks/use-debounced-field";
import { useProfile } from "@/hooks/use-profile";
import {
  BRANCHES,
  DEGREES,
  GRAD_BATCHES,
  MODES,
  SKILLS,
  STIPEND_MAX,
  TYPES,
} from "@/lib/taxonomy";
import type { OpportunityType, Profile, WorkMode } from "@/lib/types";
import { cn, formatInr } from "@/lib/utils";

export function ProfileView() {
  const { profile, updateProfile, clearProfile } = useProfile();
  const { toast } = useToast();

  const [draft, setDraft] = React.useState<Profile>(profile);

  // Re-sync when the store is reset from elsewhere.
  const storeKey = JSON.stringify(profile);
  useResetOnChange(storeKey, () => setDraft(profile));

  const dirty = JSON.stringify(draft) !== storeKey;

  const set = <K extends keyof Profile>(key: K, value: Profile[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const toggleIn = <T,>(arr: T[], value: T): T[] =>
    arr.includes(value) ? arr.filter((v) => v !== value) : [...arr, value];

  function save() {
    updateProfile(draft);
    toast(
      "Profile saved",
      "Stored in your browser. No account exists in this demo build.",
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={User}
        title="Profile"
        description="Your details and what you want to see. Used to tailor matches."
        action={
          <div className="flex gap-2">
            {dirty && (
              <Button variant="ghost" size="sm" onClick={() => setDraft(profile)}>
                Discard
              </Button>
            )}
            <Button size="sm" onClick={save} disabled={!dirty}>
              <Save />
              {dirty ? "Save changes" : "Saved"}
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
                <Label className="mb-1.5" htmlFor="p-name">Full name</Label>
                <Input
                  id="p-name"
                  value={draft.name}
                  onChange={(e) => set("name", e.target.value)}
                />
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-email">Email</Label>
                <Input
                  id="p-email"
                  type="email"
                  value={draft.email}
                  onChange={(e) => set("email", e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <Label className="mb-1.5" htmlFor="p-headline">Headline</Label>
                <Input
                  id="p-headline"
                  value={draft.headline}
                  onChange={(e) => set("headline", e.target.value)}
                  placeholder="Final-year CSE · Frontend & systems"
                />
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-location">Location</Label>
                <Input
                  id="p-location"
                  value={draft.location}
                  onChange={(e) => set("location", e.target.value)}
                />
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-college">College</Label>
                <Input
                  id="p-college"
                  value={draft.college}
                  onChange={(e) => set("college", e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <Label className="mb-1.5" htmlFor="p-bio">Bio</Label>
                <Textarea
                  id="p-bio"
                  rows={4}
                  value={draft.bio}
                  onChange={(e) => set("bio", e.target.value)}
                />
              </div>
            </div>
          </Card>

          {/* Education */}
          <Card>
            <CardTitle>Education</CardTitle>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <div>
                <Label className="mb-1.5" htmlFor="p-grad">Graduation year</Label>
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
                  <option value="">Select a year</option>
                  {GRAD_BATCHES.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-degree">Degree</Label>
                <Select
                  id="p-degree"
                  value={draft.degree}
                  onChange={(e) => set("degree", e.target.value)}
                >
                  <option value="">Select a degree</option>
                  {DEGREES.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label className="mb-1.5" htmlFor="p-branch">Branch</Label>
                <Select
                  id="p-branch"
                  value={draft.branch}
                  onChange={(e) => set("branch", e.target.value)}
                >
                  <option value="">Select a branch</option>
                  {BRANCHES.filter((b) => b !== "Any").map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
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
                    {active ? <Check className="size-3" /> : <Plus className="size-3" />}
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
                      set("links", draft.links.filter((_, j) => j !== i))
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
          <Card>
            <CardTitle>What you&apos;re looking for</CardTitle>

            <Label className="mb-2 mt-4 text-muted-2">Opportunity types</Label>
            <div className="flex flex-wrap gap-1.5">
              {TYPES.map((t) => {
                const active = draft.preferredTypes.includes(t.type);
                return (
                  <button
                    key={t.type}
                    type="button"
                    onClick={() =>
                      set(
                        "preferredTypes",
                        toggleIn<OpportunityType>(draft.preferredTypes, t.type),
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
                const active = draft.preferredModes.includes(m.value);
                return (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() =>
                      set(
                        "preferredModes",
                        toggleIn<WorkMode>(draft.preferredModes, m.value),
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
          </Card>

          <Card>
            <CardTitle>Your data</CardTitle>
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
              This profile is stored in your browser only. There is no account
              system and nothing is sent anywhere.
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4 w-full"
              onClick={() => {
                clearProfile();
                toast("Profile cleared", "All fields are back to empty.");
              }}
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
