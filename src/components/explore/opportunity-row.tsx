"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import {
  Bookmark,
  Clock,
  ExternalLink,
  GraduationCap,
  MapPin,
  Radio,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { OrgMark } from "@/components/ui/opportunity-card";
import { useApplications } from "@/hooks/use-applications";
import { useSaved } from "@/hooks/use-saved";
import { EXPERIENCE_LABEL, MODE_LABEL, TYPE_META } from "@/lib/taxonomy";
import type { Opportunity } from "@/lib/types";
import {
  cn,
  formatCompact,
  formatDeadline,
  formatPostedAt,
  isFresh,
  isUrgent,
} from "@/lib/utils";

function Meta({
  icon: Icon,
  children,
  className,
}: {
  icon: typeof MapPin;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("flex items-center gap-1.5 text-[12.5px]", className)}>
      <Icon className="size-3.5 shrink-0 text-muted-2" />
      {children}
    </span>
  );
}

export function OpportunityRow({ opportunity: o }: { opportunity: Opportunity }) {
  const { isSaved, toggleSaved } = useSaved();
  const { track, byOpportunity } = useApplications();
  const { toast } = useToast();

  const meta = TYPE_META[o.type];
  const Icon = meta.icon;
  const saved = isSaved(o.id);
  const urgent = isUrgent(o.deadlineInDays);
  const fresh = isFresh(o.postedDaysAgo);
  const tracked = byOpportunity(o.id);

  // Only state eligibility the source actually gave us.
  const eligibility = [
    o.gradBatches.length > 0
      ? `${o.gradBatches[0]}–${o.gradBatches.at(-1)} batch`
      : null,
    o.branches.includes("Any") ? "Any branch" : o.branches.slice(0, 3).join(", "),
    EXPERIENCE_LABEL[o.experienceLevel],
  ].filter(Boolean);

  function handleApply() {
    track(o.id, "applied");
    toast(
      "Marked as applied",
      o.sourceUrl
        ? "Added to your board. Opening " + o.source + " in a new tab."
        : "Added to your board.",
    );
  }

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: "easeOut" }}
      className="group relative rounded-2xl border border-line bg-surface p-4 transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-[0_20px_50px_-32px_var(--brand)] sm:p-5"
    >
      <div className="flex gap-4">
        <OrgMark mark={o.companyMark} className="size-12 shrink-0 text-[14px]" />

        <div className="min-w-0 flex-1">
          {/* Title row */}
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
            <div className="min-w-0">
              <h3 className="text-[15.5px] font-semibold leading-snug text-foreground">
                <Link
                  href={`/opportunities/${o.id}`}
                  className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:underline"
                >
                  {o.title}
                </Link>
              </h3>
              <p className="mt-0.5 text-[13px] text-muted">
                {o.company} · via {o.source}
              </p>
            </div>

            {/* Save sits above the card-wide link overlay */}
            <button
              type="button"
              onClick={() => toggleSaved(o.id)}
              aria-pressed={saved}
              aria-label={saved ? "Remove from saved" : "Save opportunity"}
              className={cn(
                "relative z-10 rounded-lg border border-line p-2 transition-colors",
                saved
                  ? "border-brand/40 bg-brand/15 text-brand-sky"
                  : "text-muted-2 hover:border-line-strong hover:text-foreground",
              )}
            >
              <Bookmark className={cn("size-4", saved && "fill-current")} />
            </button>
          </div>

          {/* Badges */}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/35 bg-brand/15 px-2.5 py-0.5 text-[11.5px] font-medium text-brand-sky">
              <Icon className="size-3" />
              {meta.label}
            </span>
            <span className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
              {MODE_LABEL[o.mode]}
            </span>
            {fresh && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 text-[11.5px] font-medium text-ok">
                <Sparkles className="size-3" />
                New
              </span>
            )}
            {o.trending && (
              <span className="inline-flex items-center gap-1 rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                <TrendingUp className="size-3" />
                Trending
              </span>
            )}
            {tracked && (
              <span className="rounded-full border border-violet-400/30 bg-violet-400/10 px-2.5 py-0.5 text-[11.5px] font-medium text-violet-300">
                On your board
              </span>
            )}
          </div>

          {/* Meta grid */}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-muted">
            <Meta icon={MapPin}>{o.location}</Meta>
            <Meta icon={Wallet}>{o.stipendLabel}</Meta>
            <Meta
              icon={Clock}
              className={urgent ? "font-medium text-warn" : undefined}
            >
              {formatDeadline(o.deadlineInDays)}
            </Meta>
            <Meta icon={Radio}>Posted {formatPostedAt(o.postedDaysAgo)}</Meta>
            {o.applicants !== undefined && (
              <Meta icon={Users}>
                {formatCompact(o.applicants)} applicants
              </Meta>
            )}
          </div>

          {/* Skills */}
          {o.skills.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {o.skills.map((s) => (
                <span
                  key={s}
                  className="rounded-md border border-line bg-foreground/[0.03] px-2 py-0.5 text-[11.5px] text-muted"
                >
                  {s}
                </span>
              ))}
            </div>
          )}

          {/* Eligibility */}
          <div className="mt-3 flex items-start gap-1.5 text-[12px] text-muted-2">
            <GraduationCap className="mt-px size-3.5 shrink-0" />
            <span>{eligibility.join(" · ")}</span>
          </div>

          {/* Actions */}
          <div className="relative z-10 mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            {o.sourceUrl ? (
              <Button size="sm" asChild>
                <a
                  href={o.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={handleApply}
                >
                  {meta.applyLabel}
                  <ExternalLink />
                </a>
              </Button>
            ) : (
              <Button size="sm" onClick={handleApply}>
                Mark applied
              </Button>
            )}
            <Button size="sm" variant="secondary" asChild>
              <Link href={`/opportunities/${o.id}`}>View details</Link>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => toggleSaved(o.id)}
              className={saved ? "text-brand-sky" : undefined}
            >
              <Bookmark className={cn(saved && "fill-current")} />
              {saved ? "Saved" : "Save"}
            </Button>
          </div>
        </div>
      </div>
    </motion.article>
  );
}
