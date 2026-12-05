"use client";

import Link from "next/link";
import {
  ArrowLeft,
  Bookmark,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  GraduationCap,
  Gift,
  Info,
  KanbanSquare,
  ListChecks,
  MapPin,
  Radio,
  Route,
  Users,
  Wallet,
} from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { OpportunityRow } from "@/components/explore/opportunity-row";
import { Button } from "@/components/ui/button";
import { OrgMark } from "@/components/ui/opportunity-card";
import { Card, CardTitle } from "@/components/ui/surface";
import { useApplications } from "@/hooks/use-applications";
import { useSaved } from "@/hooks/use-saved";
import {
  EXPERIENCE_LABEL,
  MODE_LABEL,
  ROLE_CATEGORY_LABEL,
  STAGE_META,
  TYPE_META,
} from "@/lib/taxonomy";
import type { Opportunity } from "@/lib/types";
import {
  cn,
  formatCompact,
  formatDeadline,
  formatPostedAt,
  isUrgent,
} from "@/lib/utils";

function Fact({
  icon: Icon,
  label,
  value,
  tone,
}: {
  icon: typeof MapPin;
  label: string;
  value: string;
  tone?: "warn";
}) {
  return (
    <div className="rounded-xl border border-line bg-foreground/[0.02] p-3">
      <p className="flex items-center gap-1.5 text-[11.5px] text-muted-2">
        <Icon className="size-3.5" />
        {label}
      </p>
      <p
        className={cn(
          "mt-1.5 text-[13.5px] font-medium text-foreground",
          tone === "warn" && "text-warn",
        )}
      >
        {value}
      </p>
    </div>
  );
}

function BulletList({
  items,
  icon: Icon,
}: {
  items: string[];
  icon: typeof CheckCircle2;
}) {
  return (
    <ul className="mt-4 space-y-2.5">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-2.5">
          <Icon className="mt-0.5 size-4 shrink-0 text-brand-sky" />
          <span className="text-[13.5px] leading-relaxed text-muted">
            {item}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function OpportunityDetailView({
  opportunity: o,
  similar,
}: {
  opportunity: Opportunity;
  similar: Opportunity[];
}) {
  const { isSaved, toggleSaved } = useSaved();
  const { track, byOpportunity } = useApplications();
  const { toast } = useToast();

  const meta = TYPE_META[o.type];
  const Icon = meta.icon;
  const saved = isSaved(o.id);
  const tracked = byOpportunity(o.id);
  const urgent = isUrgent(o.deadlineInDays);

  return (
    <div className="space-y-6">
      <Link
        href="/explore"
        className="inline-flex items-center gap-1.5 text-[13px] text-muted transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" />
        Back to Discover
      </Link>

      {/* Header */}
      <Card className="relative overflow-hidden p-6 sm:p-7">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 size-64 rounded-full bg-brand/15 blur-[90px]"
        />

        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start">
          <OrgMark mark={o.companyMark} className="size-14 text-[17px]" />

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/35 bg-brand/15 px-2.5 py-0.5 text-[11.5px] font-medium text-brand-sky">
                <Icon className="size-3" />
                {meta.label}
              </span>
              <span className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                {ROLE_CATEGORY_LABEL[o.roleCategory]}
              </span>
              <span className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                {MODE_LABEL[o.mode]}
              </span>
              {tracked && (
                <span className="rounded-full border border-violet-400/30 bg-violet-400/10 px-2.5 py-0.5 text-[11.5px] font-medium text-violet-300">
                  {STAGE_META[tracked.stage].label} on your board
                </span>
              )}
            </div>

            <h1 className="mt-3 text-[24px] font-bold leading-tight tracking-[-0.02em] text-foreground sm:text-[28px]">
              {o.title}
            </h1>

            <p className="mt-1.5 text-[14px] text-muted">
              {o.company} · {o.location} · listed via {o.source}
            </p>

            <p className="mt-4 max-w-[640px] text-[14.5px] leading-relaxed text-muted">
              {o.summary}
            </p>

            <div className="mt-5 flex flex-wrap gap-2">
              {o.sourceUrl ? (
                <Button asChild>
                  <a
                    href={o.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => track(o.id, "applied")}
                  >
                    {meta.applyLabel} on {o.source}
                    <ExternalLink />
                  </a>
                </Button>
              ) : (
                <Button
                  onClick={() => {
                    track(o.id, "applied");
                    toast(
                      "Marked as applied",
                      "Added to your board. This listing has no application link.",
                    );
                  }}
                >
                  Mark as applied
                </Button>
              )}

              <Button
                variant="secondary"
                onClick={() => toggleSaved(o.id)}
                className={saved ? "text-brand-sky" : undefined}
              >
                <Bookmark className={cn(saved && "fill-current")} />
                {saved ? "Saved" : "Save"}
              </Button>

              <Button variant="ghost" asChild>
                <Link href="/applications">
                  <KanbanSquare />
                  Open board
                </Link>
              </Button>
            </div>
          </div>
        </div>
      </Card>

      {/* Key facts */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Fact icon={Wallet} label="Compensation" value={o.stipendLabel} />
        <Fact
          icon={Clock}
          label="Deadline"
          value={formatDeadline(o.deadlineInDays)}
          tone={urgent ? "warn" : undefined}
        />
        <Fact
          icon={Radio}
          label="Posted"
          value={formatPostedAt(o.postedDaysAgo)}
        />
        <Fact
          icon={Users}
          label="Applicants"
          value={
            o.applicants !== undefined ? formatCompact(o.applicants) : "Unknown"
          }
        />
        <Fact
          icon={GraduationCap}
          label="Experience"
          value={EXPERIENCE_LABEL[o.experienceLevel]}
        />
        <Fact icon={MapPin} label="Work mode" value={MODE_LABEL[o.mode]} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-5">
          {/* Each section renders only if the source supplied it — nothing is
              generated to fill a gap. */}
          {o.highlights && o.highlights.length > 0 && (
            <Card>
              <CardTitle icon={Gift}>Highlights</CardTitle>
              <BulletList items={o.highlights} icon={CheckCircle2} />
            </Card>
          )}

          {o.responsibilities && o.responsibilities.length > 0 && (
            <Card>
              <CardTitle icon={ListChecks}>
                {o.type === "scholarship"
                  ? "What you'll submit"
                  : "What you'll do"}
              </CardTitle>
              <BulletList items={o.responsibilities} icon={CheckCircle2} />
            </Card>
          )}

          {o.requirements && o.requirements.length > 0 && (
            <Card>
              <CardTitle icon={GraduationCap}>Requirements</CardTitle>
              <BulletList items={o.requirements} icon={CheckCircle2} />
            </Card>
          )}

          {o.perks && o.perks.length > 0 && (
            <Card>
              <CardTitle icon={Gift}>What you get</CardTitle>
              <BulletList items={o.perks} icon={CheckCircle2} />
            </Card>
          )}

          {o.process && o.process.length > 0 && (
            <Card>
              <CardTitle icon={Route}>Selection process</CardTitle>
              <ol className="mt-4 space-y-3">
                {o.process.map((step, i) => (
                  <li key={step} className="flex items-start gap-3">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full border border-line bg-foreground/[0.03] text-[11.5px] font-semibold text-muted">
                      {i + 1}
                    </span>
                    <span className="pt-0.5 text-[13.5px] text-muted">
                      {step}
                    </span>
                  </li>
                ))}
              </ol>
            </Card>
          )}

          {!o.summary &&
            !o.responsibilities?.length &&
            !o.requirements?.length && (
              <Card>
                <p className="text-[13.5px] leading-relaxed text-muted">
                  This source provided only the headline details. Open the
                  original posting for the full description.
                </p>
              </Card>
            )}
        </div>

        {/* Sidebar */}
        <aside className="space-y-5">
          {o.skills.length > 0 && (
            <Card>
              <CardTitle>Skills</CardTitle>
              <div className="mt-3.5 flex flex-wrap gap-1.5">
                {o.skills.map((s) => (
                  <Link
                    key={s}
                    href={`/explore?skills=${encodeURIComponent(s)}`}
                    className="rounded-md border border-line bg-foreground/[0.03] px-2 py-1 text-[12px] text-muted transition-colors hover:border-brand/40 hover:text-foreground"
                  >
                    {s}
                  </Link>
                ))}
              </div>
            </Card>
          )}

          <Card>
            <CardTitle icon={CalendarClock}>Eligibility</CardTitle>
            <dl className="mt-3.5 space-y-2.5 text-[13px]">
              <div className="flex justify-between gap-3">
                <dt className="text-muted-2">Batch</dt>
                <dd className="text-right text-foreground">
                  {o.gradBatches.join(", ")}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-2">Degree</dt>
                <dd className="text-right text-foreground">
                  {o.degrees.join(", ")}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-2">Branch</dt>
                <dd className="text-right text-foreground">
                  {o.branches.join(", ")}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted-2">Experience</dt>
                <dd className="text-right text-foreground">
                  {EXPERIENCE_LABEL[o.experienceLevel]}
                </dd>
              </div>
            </dl>
          </Card>

          {o.aboutCompany && (
            <Card>
              <CardTitle icon={Building2}>About {o.company}</CardTitle>
              <p className="mt-3.5 text-[13px] leading-relaxed text-muted">
                {o.aboutCompany}
              </p>
              {o.teamSize && (
                <p className="mt-3 text-[12px] text-muted-2">
                  Team size: {o.teamSize}
                </p>
              )}
            </Card>
          )}

          <div className="flex items-start gap-2.5 rounded-xl border border-line bg-foreground/[0.02] p-3.5">
            <Info className="mt-0.5 size-4 shrink-0 text-muted-2" />
            <p className="text-[12px] leading-relaxed text-muted-2">
              Aggregated from {o.source}. Noddy does not host applications —
              apply on the original posting.
            </p>
          </div>
        </aside>
      </div>

      {similar.length > 0 && (
        <section className="space-y-3 pt-2">
          <h2 className="text-[16px] font-semibold text-foreground">
            Similar opportunities
          </h2>
          {similar.map((s) => (
            <OpportunityRow key={s.id} opportunity={s} />
          ))}
        </section>
      )}
    </div>
  );
}
