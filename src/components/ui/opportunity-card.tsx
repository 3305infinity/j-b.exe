"use client";

import { Bookmark, Clock, MapPin, TrendingUp } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/providers/toast-provider";
import { useSaved } from "@/hooks/use-saved";
import { MODE_LABEL, TYPE_META } from "@/lib/taxonomy";
import type { Opportunity } from "@/lib/types";
import { cn, formatDeadline, formatPostedAt, isUrgent } from "@/lib/utils";

export function OrgMark({
  mark,
  className,
}: {
  mark: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center rounded-lg bg-gradient-to-br from-brand-sky/25 to-brand-violet/25 text-[13px] font-bold tracking-tight text-foreground ring-1 ring-inset ring-line-strong",
        className,
      )}
    >
      {mark}
    </span>
  );
}

export function OpportunityCard({
  opportunity,
  className,
  style,
}: {
  opportunity: Opportunity;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { isSaved, toggleSaved } = useSaved();
  const { toast } = useToast();

  const meta = TYPE_META[opportunity.type];
  const Icon = meta.icon;
  const saved = isSaved(opportunity.id);
  const urgent = isUrgent(opportunity.deadlineInDays);

  return (
    <article
      style={style}
      className={cn(
        "group relative flex flex-col gap-4 rounded-2xl border border-line bg-surface p-5 transition-[transform,border-color,box-shadow] duration-300 hover:-translate-y-1 hover:border-line-strong hover:shadow-[0_24px_60px_-28px_var(--brand)]",
        className,
      )}
    >
      <div className="flex items-start gap-3.5">
        <OrgMark mark={opportunity.companyMark} className="size-11" />

        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] font-semibold leading-snug text-foreground">
            {opportunity.title}
          </h3>
          <p className="mt-0.5 truncate text-[13px] text-muted">
            {opportunity.company} · {formatPostedAt(opportunity.postedDaysAgo)}
          </p>
        </div>

        <button
          type="button"
          onClick={() => toggleSaved(opportunity.id)}
          aria-pressed={saved}
          aria-label={saved ? "Remove from saved" : "Save opportunity"}
          className={cn(
            "rounded-lg border border-line p-2 transition-colors",
            saved
              ? "border-brand/40 bg-brand/15 text-brand-sky"
              : "text-muted-2 hover:border-line-strong hover:text-foreground",
          )}
        >
          <Bookmark className={cn("size-4", saved && "fill-current")} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="brand">
          <Icon />
          {meta.label}
        </Badge>
        {opportunity.trending && (
          <Badge variant="success">
            <TrendingUp />
            Trending
          </Badge>
        )}
        {opportunity.skills.slice(0, 2).map((tag) => (
          <Badge key={tag}>{tag}</Badge>
        ))}
      </div>

      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-muted">
        <div className="flex items-center gap-1.5">
          <dt className="sr-only">Location</dt>
          <MapPin className="size-3.5 text-muted-2" />
          <dd>
            {opportunity.location} · {MODE_LABEL[opportunity.mode]}
          </dd>
        </div>
        <div className="flex items-center gap-1.5">
          <dt className="sr-only">Deadline</dt>
          <Clock
            className={cn(
              "size-3.5",
              urgent ? "text-warn" : "text-muted-2",
            )}
          />
          <dd className={cn(urgent && "font-medium text-warn")}>
            {formatDeadline(opportunity.deadlineInDays)}
          </dd>
        </div>
      </dl>

      <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-4">
        <span className="truncate text-[13px] font-medium text-foreground/80">
          {opportunity.stipendLabel}
        </span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            toast(
              `${meta.applyLabel} — ${opportunity.company}`,
              "Sample listing. Connect a real data source to enable applications.",
            )
          }
        >
          {meta.applyLabel}
        </Button>
      </div>
    </article>
  );
}
