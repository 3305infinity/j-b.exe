"use client";

import * as React from "react";
import { ArrowLeft, Eye, Loader2, Save, Send } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardTitle } from "@/components/ui/surface";
import { OpportunityCard } from "@/components/ui/opportunity-card";
import type { JobCard } from "@/lib/api";
import {
  TYPE_LABELS,
  composeSalaryRaw,
  fieldsFor,
  moneyLabel,
} from "@/lib/admin-fields";
import { cn } from "@/lib/utils";

/**
 * Add or edit an opportunity.
 *
 * Two things make this different from a generic CRUD form.
 *
 * **The fields change with the type.** Choosing "Hackathon" removes the
 * stipend and experience boxes and offers a prize pool instead — see
 * `lib/admin-fields`. A hidden field is not sent, so it is stored as "not
 * stated" rather than as an empty string that later reads as a real value.
 *
 * **The preview is the real card.** The panel on the right renders
 * `<OpportunityCard>` — the same component the public grid uses — fed from
 * the form's current values. There is no second rendering to drift out of
 * sync, so what is previewed is what ships.
 */

export interface FormValues {
  id?: string;
  title: string;
  companyName: string;
  companyLogoUrl: string;
  companyWebsite: string;
  type: string;
  roleCategory: string;
  location: string;
  city: string;
  country: string;
  mode: string;
  salaryMin: string;
  salaryMax: string;
  salaryCurrency: string;
  salaryPeriod: string;
  salaryRaw: string;
  skills: string;
  deadline: string;
  postedAt: string;
  experienceLevel: string;
  gradBatches: string;
  degrees: string;
  branches: string;
  descriptionText: string;
  applicationUrl: string;
}

export const EMPTY_FORM: FormValues = {
  title: "",
  companyName: "",
  companyLogoUrl: "",
  companyWebsite: "",
  type: "FULL_TIME",
  roleCategory: "ENGINEERING",
  location: "",
  city: "",
  country: "India",
  mode: "UNKNOWN",
  salaryMin: "",
  salaryMax: "",
  salaryCurrency: "INR",
  salaryPeriod: "month",
  salaryRaw: "",
  skills: "",
  deadline: "",
  postedAt: "",
  experienceLevel: "UNKNOWN",
  gradBatches: "",
  degrees: "",
  branches: "",
  descriptionText: "",
  applicationUrl: "",
};

/* ------------------------------- controls ------------------------------- */

function Row({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("block", className)}>
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {hint && <span className="ml-2 text-[12px] text-muted-2">{hint}</span>}
      <div className="mt-1.5">{children}</div>
      {error && <p className="mt-1.5 text-[12.5px] text-[var(--err)]">{error}</p>}
    </label>
  );
}

const SELECT_CLASS =
  "h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-[14px] text-foreground outline-none transition-colors focus:border-brand-sky";

function Select({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={SELECT_CLASS}
    >
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

/* -------------------------------- preview ------------------------------- */

/** Build the public card shape from form values, inventing nothing. */
function toPreviewCard(values: FormValues): JobCard {
  const list = (raw: string) =>
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

  const min = values.salaryMin ? Number(values.salaryMin) : null;
  const max = values.salaryMax ? Number(values.salaryMax) : null;
  const raw =
    values.salaryRaw ||
    composeSalaryRaw({
      min,
      max,
      currency: values.salaryCurrency || null,
      period: values.salaryPeriod || null,
    });
  const hasMoney = Boolean(raw);

  const mark =
    values.companyName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || "??";

  const now = new Date().toISOString();

  return {
    // The preview is never saved and never fetched; this id exists only so
    // the card's save button has something to key on while disabled.
    id: values.id ?? "preview",
    slug: "preview",
    title: values.title || "Untitled opportunity",
    company: values.companyName || "Unnamed organisation",
    companySlug: "preview",
    companyMark: mark,
    type: values.type,
    roleCategory: values.roleCategory,
    location: values.location || null,
    country: values.country || null,
    mode: values.mode,
    compensation: {
      // "undisclosed" is what the card reads as "not stated", so an empty
      // money field previews as an absent line rather than as ₹0.
      kind: hasMoney ? "paid" : "undisclosed",
      raw,
      currency: values.salaryCurrency || null,
      period: values.salaryPeriod || null,
      min,
      max,
      monthlyInrMin: null,
      monthlyInrMax: null,
      isApproximate: false,
    },
    postedAt: values.postedAt || null,
    deadline: values.deadline || null,
    lastVerifiedAt: now,
    requiredSkills: list(values.skills),
    preferredSkills: [],
    eligibility: {
      gradBatches: list(values.gradBatches).map(Number).filter(Number.isFinite),
      minCgpa: null,
      maxBacklogs: null,
      degrees: list(values.degrees),
      branches: list(values.branches),
      minExperienceYears: null,
    },
    experienceLevel: values.experienceLevel,
    applicationUrl: values.applicationUrl || "https://example.com",
    sources: [],
    intelligenceStatus: "NONE",
    lifecycle: "ACTIVE",
    freshness: {
      state: "fresh",
      label: "Added by us",
      detail: "Entered directly, not fetched from a job board.",
      daysSinceVerified: 0,
      firstSeenAt: now,
      lastSeenAt: now,
      lastVerifiedAt: now,
      contentUpdatedAt: now,
      stillListedAtSource: true,
    },
    link: { status: "PENDING", checkedAt: null, note: null },
  };
}

/* --------------------------------- form --------------------------------- */

export function OpportunityForm({
  initial,
  onCancel,
  onSaved,
}: {
  initial: FormValues;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [values, setValues] = React.useState<FormValues>(initial);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<null | "DRAFT" | "PUBLISHED">(null);
  const [failure, setFailure] = React.useState<string | null>(null);

  const shown = React.useMemo(() => fieldsFor(values.type), [values.type]);
  const editing = Boolean(initial.id);

  function set<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: value }));
    // Clearing the error as soon as the field is touched: leaving it there
    // while the user fixes it reads as "still wrong".
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key as string];
      return next;
    });
  }

  /** Only the fields this type actually shows. The rest stay unset. */
  function payload(publication: "DRAFT" | "PUBLISHED") {
    const include = <T,>(key: Parameters<typeof shown.has>[0], value: T) =>
      shown.has(key) ? value : undefined;

    return {
      title: values.title,
      companyName: values.companyName,
      companyLogoUrl: values.companyLogoUrl || undefined,
      companyWebsite: values.companyWebsite || undefined,
      type: values.type,
      roleCategory: include("roleCategory", values.roleCategory),
      location: include("location", values.location),
      city: include("city", values.city),
      country: include("country", values.country),
      mode: include("mode", values.mode),
      salaryMin:
        shown.has("pay") || shown.has("stipend") ? values.salaryMin : undefined,
      salaryMax:
        shown.has("pay") || shown.has("stipend") ? values.salaryMax : undefined,
      salaryCurrency:
        shown.has("pay") || shown.has("stipend")
          ? values.salaryCurrency
          : undefined,
      salaryPeriod:
        shown.has("pay") || shown.has("stipend")
          ? values.salaryPeriod
          : undefined,
      // The free-text amount carries the prize pool as well as an unusual
      // pay description, so it is sent whenever either field is on show.
      salaryRaw:
        shown.has("prize") || shown.has("pay") || shown.has("stipend")
          ? values.salaryRaw
          : undefined,
      skills: include("skills", values.skills),
      deadline: include("deadline", values.deadline),
      postedAt: include("postedAt", values.postedAt),
      experienceLevel: include("experienceLevel", values.experienceLevel),
      gradBatches: include("gradBatches", values.gradBatches),
      degrees: include("degrees", values.degrees),
      branches: include("branches", values.branches),
      descriptionText: values.descriptionText,
      applicationUrl: values.applicationUrl,
      publication,
    };
  }

  async function save(publication: "DRAFT" | "PUBLISHED") {
    setBusy(publication);
    setFailure(null);
    setErrors({});

    try {
      const response = await fetch(
        editing ? `/api/admin/opportunities/${initial.id}` : "/api/admin/opportunities",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload(publication)),
        },
      );

      if (response.status === 422) {
        const body = (await response.json()) as {
          errors?: { field: string; message: string }[];
        };
        const map: Record<string, string> = {};
        for (const e of body.errors ?? []) map[e.field] = e.message;
        setErrors(map);
        setFailure("Some fields need attention.");
        setBusy(null);
        return;
      }

      if (!response.ok) {
        setFailure(
          response.status === 403
            ? "Your account no longer has administrator access."
            : `The server refused this (${response.status}).`,
        );
        setBusy(null);
        return;
      }

      onSaved(
        publication === "PUBLISHED"
          ? "Published. It is in the catalogue now."
          : "Saved as a draft. Nobody else can see it yet.",
      );
    } catch (cause) {
      // Same rule as the login form: never leave a spinner with no reason.
      setFailure(
        cause instanceof Error && cause.message
          ? `Could not reach the server: ${cause.message}`
          : "Could not reach the server.",
      );
      setBusy(null);
    }
  }

  const preview = React.useMemo(() => toPreviewCard(values), [values]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          <ArrowLeft />
          Back to listings
        </Button>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => save("DRAFT")}
            disabled={busy !== null}
          >
            {busy === "DRAFT" ? <Loader2 className="animate-spin" /> : <Save />}
            Save draft
          </Button>
          <Button
            size="sm"
            onClick={() => save("PUBLISHED")}
            disabled={busy !== null}
          >
            {busy === "PUBLISHED" ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Send />
            )}
            Publish
          </Button>
        </div>
      </div>

      {failure && (
        <div className="rounded-xl border border-[var(--err)]/40 bg-[var(--err)]/[0.07] px-4 py-3 text-[13.5px] text-foreground">
          {failure}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <Card className="space-y-4">
            <CardTitle>The opportunity</CardTitle>

            <Row label="Title" error={errors.title}>
              <Input
                value={values.title}
                onChange={(e) => set("title", e.target.value)}
                placeholder="Software Engineer Intern"
              />
            </Row>

            <div className="grid gap-4 sm:grid-cols-2">
              <Row label="Kind">
                <Select
                  value={values.type}
                  onChange={(v) => set("type", v)}
                  options={Object.entries(TYPE_LABELS)}
                />
              </Row>
              <Row
                label="Company or organiser"
                error={errors.companyName}
              >
                <Input
                  value={values.companyName}
                  onChange={(e) => set("companyName", e.target.value)}
                  placeholder="Zomato"
                />
              </Row>
            </div>

            <Row
              label="Apply link"
              hint="where the reader lands"
              error={errors.applicationUrl}
            >
              <Input
                value={values.applicationUrl}
                onChange={(e) => set("applicationUrl", e.target.value)}
                placeholder="https://careers.example.com/role/123"
              />
            </Row>

            {shown.has("roleCategory") && (
              <Row label="Role area">
                <Select
                  value={values.roleCategory}
                  onChange={(v) => set("roleCategory", v)}
                  options={[
                    ["ENGINEERING", "Engineering"],
                    ["DATA", "Data"],
                    ["DESIGN", "Design"],
                    ["PRODUCT", "Product"],
                    ["RESEARCH", "Research"],
                    ["BUSINESS", "Business"],
                    ["OTHER", "Other"],
                  ]}
                />
              </Row>
            )}

            <Row label="Description" hint="plain text">
              <textarea
                value={values.descriptionText}
                onChange={(e) => set("descriptionText", e.target.value)}
                rows={8}
                placeholder="What the work is, who it is for, how to apply."
                className="w-full rounded-lg border border-line-strong bg-surface p-3 text-[14px] leading-relaxed text-foreground outline-none transition-colors focus:border-brand-sky"
              />
            </Row>
          </Card>

          <Card className="space-y-4">
            <CardTitle>Where and when</CardTitle>

            <div className="grid gap-4 sm:grid-cols-2">
              {shown.has("location") && (
                <Row label="Location" hint="as written">
                  <Input
                    value={values.location}
                    onChange={(e) => set("location", e.target.value)}
                    placeholder="Bengaluru, Karnataka"
                  />
                </Row>
              )}
              {shown.has("mode") && (
                <Row label="Work mode">
                  <Select
                    value={values.mode}
                    onChange={(v) => set("mode", v)}
                    options={[
                      ["UNKNOWN", "Not stated"],
                      ["ONSITE", "On-site"],
                      ["HYBRID", "Hybrid"],
                      ["REMOTE", "Remote"],
                    ]}
                  />
                </Row>
              )}
              {shown.has("city") && (
                <Row label="City">
                  <Input
                    value={values.city}
                    onChange={(e) => set("city", e.target.value)}
                    placeholder="Bengaluru"
                  />
                </Row>
              )}
              {shown.has("country") && (
                <Row
                  label="Country"
                  hint="drives the India filter"
                >
                  <Input
                    value={values.country}
                    onChange={(e) => set("country", e.target.value)}
                    placeholder="India"
                  />
                </Row>
              )}
              {shown.has("deadline") && (
                <Row label="Deadline" hint="optional">
                  <Input
                    type="date"
                    value={values.deadline}
                    onChange={(e) => set("deadline", e.target.value)}
                  />
                </Row>
              )}
              {shown.has("postedAt") && (
                <Row label="Posted on" hint="optional">
                  <Input
                    type="date"
                    value={values.postedAt}
                    onChange={(e) => set("postedAt", e.target.value)}
                  />
                </Row>
              )}
            </div>
          </Card>

          {(shown.has("pay") || shown.has("stipend") || shown.has("prize")) && (
            <Card className="space-y-4">
              <CardTitle>{moneyLabel(values.type)}</CardTitle>

              <p className="text-[13px] leading-relaxed text-muted">
                Leave these empty if the amount is not stated. An empty box is
                recorded as “not stated”, never as zero — the filters depend on
                the difference.
              </p>

              {shown.has("prize") ? (
                <Row label="Amount" hint="free text, as published">
                  <Input
                    value={values.salaryRaw}
                    onChange={(e) => set("salaryRaw", e.target.value)}
                    placeholder="₹5,00,000 prize pool"
                  />
                </Row>
              ) : (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Row label="Minimum" error={errors.salaryMin}>
                      <Input
                        inputMode="numeric"
                        value={values.salaryMin}
                        onChange={(e) => set("salaryMin", e.target.value)}
                        placeholder="25000"
                      />
                    </Row>
                    <Row label="Maximum" error={errors.salaryMax}>
                      <Input
                        inputMode="numeric"
                        value={values.salaryMax}
                        onChange={(e) => set("salaryMax", e.target.value)}
                        placeholder="40000"
                      />
                    </Row>
                    <Row label="Currency">
                      <Input
                        value={values.salaryCurrency}
                        onChange={(e) => set("salaryCurrency", e.target.value)}
                        placeholder="INR"
                      />
                    </Row>
                    <Row label="Per">
                      <Select
                        value={values.salaryPeriod}
                        onChange={(v) => set("salaryPeriod", v)}
                        options={[
                          ["month", "Month"],
                          ["year", "Year"],
                          ["week", "Week"],
                          ["hour", "Hour"],
                        ]}
                      />
                    </Row>
                  </div>
                  <Row label="Or describe it" hint="used when there is no range">
                    <Input
                      value={values.salaryRaw}
                      onChange={(e) => set("salaryRaw", e.target.value)}
                      placeholder="₹25,000–40,000 per month + performance bonus"
                    />
                  </Row>
                </>
              )}
            </Card>
          )}

          {(shown.has("skills") ||
            shown.has("degrees") ||
            shown.has("branches") ||
            shown.has("gradBatches") ||
            shown.has("experienceLevel")) && (
            <Card className="space-y-4">
              <CardTitle>Who it is for</CardTitle>

              {shown.has("skills") && (
                <Row label="Skills" hint="comma separated">
                  <Input
                    value={values.skills}
                    onChange={(e) => set("skills", e.target.value)}
                    placeholder="React, TypeScript, Postgres"
                  />
                </Row>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                {shown.has("experienceLevel") && (
                  <Row label="Experience">
                    <Select
                      value={values.experienceLevel}
                      onChange={(v) => set("experienceLevel", v)}
                      options={[
                        ["UNKNOWN", "Not stated"],
                        ["NONE", "No experience needed"],
                        ["ENTRY", "Entry level"],
                        ["MID", "Mid level"],
                      ]}
                    />
                  </Row>
                )}
                {shown.has("gradBatches") && (
                  <Row label="Graduating batches" hint="e.g. 2026, 2027">
                    <Input
                      value={values.gradBatches}
                      onChange={(e) => set("gradBatches", e.target.value)}
                      placeholder="2026, 2027"
                    />
                  </Row>
                )}
                {shown.has("degrees") && (
                  <Row label="Degrees" hint="comma separated">
                    <Input
                      value={values.degrees}
                      onChange={(e) => set("degrees", e.target.value)}
                      placeholder="B.Tech, B.E."
                    />
                  </Row>
                )}
                {shown.has("branches") && (
                  <Row label="Branches" hint="comma separated">
                    <Input
                      value={values.branches}
                      onChange={(e) => set("branches", e.target.value)}
                      placeholder="CSE, IT, ECE"
                    />
                  </Row>
                )}
              </div>
            </Card>
          )}

          <Card className="space-y-4">
            <CardTitle>Logo</CardTitle>
            <p className="text-[13px] leading-relaxed text-muted">
              Optional. Without one, cards show the organisation’s initials —
              the same mark every ingested listing falls back to. A logo is
              only set if this company does not already have one.
            </p>
            <Row
              label="Logo image URL"
              hint="https://…"
              error={errors.companyLogoUrl}
            >
              <Input
                value={values.companyLogoUrl}
                onChange={(e) => set("companyLogoUrl", e.target.value)}
                placeholder="https://example.com/logo.png"
              />
            </Row>
            <Row
              label="Company website"
              hint="optional"
              error={errors.companyWebsite}
            >
              <Input
                value={values.companyWebsite}
                onChange={(e) => set("companyWebsite", e.target.value)}
                placeholder="https://example.com"
              />
            </Row>
          </Card>
        </div>

        <div className="lg:sticky lg:top-6 lg:self-start">
          <div className="mb-3 flex items-center gap-2 text-[13px] font-medium text-muted">
            <Eye className="size-4" />
            Exactly how it will appear
          </div>
          <OpportunityCard job={preview} />
          {values.descriptionText.trim() && (
            <Card className="mt-4">
              <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-muted">
                {values.descriptionText.slice(0, 600)}
                {values.descriptionText.length > 600 ? "…" : ""}
              </p>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
