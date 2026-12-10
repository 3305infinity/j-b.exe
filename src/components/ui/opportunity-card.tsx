"use client";

import * as React from "react";
import Link from "next/link";
import { Bookmark, Clock, ExternalLink, MapPin } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/providers/toast-provider";
import { useRequireAuth } from "@/hooks/use-auth";
import { useSaved } from "@/hooks/use-saved";
import {
  describeCompensation,
  describeDeadline,
  describePlace,
  describePosted,
  type JobCard,
} from "@/lib/api";
import { toModeKey, toTypeKey } from "@/lib/enums";
import { scriptLabel } from "@/lib/script";
import { MODE_LABEL, TYPE_META } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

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

/**
 * The grid-shaped card used on the landing page.
 *
 * Apply opens the employer's own posting in a new tab. It is a real link, not
 * a toast — and it never writes to the application tracker, because opening a
 * form is not the same as having applied.
 */
export function OpportunityCard({
  job,
  className,
  style,
}: {
  job: JobCard;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { isSaved, toggleSaved } = useSaved();
  const { ensureSignedIn } = useRequireAuth();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);

  const meta = TYPE_META[toTypeKey(job.type)];
  const Icon = meta?.icon;
  const saved = isSaved(job.id);
  const mode = toModeKey(job.mode);
  const deadline = describeDeadline(job.deadline);
  const posted = describePosted(job.postedAt);
  const pay = describeCompensation(job.compensation);
  const script = scriptLabel(job.title);
  const place = describePlace(job.location, job.country);

  async function onSave() {
    if (!ensureSignedIn()) return;
    setBusy(true);
    try {
      await toggleSaved(job.id);
    } catch (e) {
      toast("Could not save", e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      style={style}
      className={cn(
        /*
         * Flat. A card is a surface with an edge, not a light source —
         * the purple bloom under every one of these was what made the
         * page read as generated. Hover changes the border and nothing
         * else, which is enough to say "this is clickable".
         */
        "group relative flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 transition-colors duration-200 hover:border-line-strong hover:bg-foreground/[0.02]",
        className,
      )}
    >
      <div className="flex items-start gap-3.5">
        <OrgMark mark={job.companyMark} className="size-11" />

        <div className="min-w-0 flex-1">
          <h3
            dir="auto"
            className="truncate text-[15px] font-semibold leading-snug text-foreground"
          >
            <Link
              href={`/opportunities/${job.id}`}
              className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:underline"
            >
              {job.title}
            </Link>
          </h3>
          <p className="mt-0.5 truncate text-[13px] text-muted">
            {job.company}
            {posted ? ` · ${posted.replace("Posted ", "")}` : ""}
          </p>
        </div>

        <button
          type="button"
          onClick={onSave}
          disabled={busy}
          aria-pressed={saved}
          aria-label={saved ? "Remove from saved" : "Save opportunity"}
          className={cn(
            "relative z-10 rounded-lg border border-line p-2 transition-colors disabled:opacity-50",
            saved
              ? "border-brand/40 bg-brand/15 text-brand-sky"
              : "text-muted-2 hover:border-line-strong hover:text-foreground",
          )}
        >
          <Bookmark className={cn("size-4", saved && "fill-current")} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {meta && (
          <Badge variant="brand">
            {Icon && <Icon />}
            {meta.label}
          </Badge>
        )}
        {/*
          Shown unchanged, and labelled rather than translated — see
          `@/lib/script`. Naming the script is a fact about the characters;
          naming the language would be a guess, and an English title we
          invented would be a fabricated job title.
        */}
        {script && (
          <Badge title="Posted by the employer in this writing system. The title is shown unchanged — we do not translate listings.">
            {script}
          </Badge>
        )}
        {/* Only skills the employer actually asked for. */}
        {job.requiredSkills.slice(0, 2).map((tag) => (
          <Badge key={tag}>{tag}</Badge>
        ))}
      </div>

      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-muted">
        <div className="flex items-center gap-1.5">
          <dt className="sr-only">Location</dt>
          <MapPin className="size-3.5 text-muted-2" />
          {/* Employer wording, resolved country, work mode — the country
              only when the wording does not already carry it. */}
          <dd>
            {[place.text, place.country, mode ? MODE_LABEL[mode] : null]
              .filter(Boolean)
              .join(" · ")}
          </dd>
        </div>
        <div className="flex items-center gap-1.5">
          <dt className="sr-only">Deadline</dt>
          <Clock
            className={cn(
              "size-3.5",
              deadline?.urgent ? "text-warn" : "text-muted-2",
            )}
          />
          <dd
            className={cn(
              deadline?.urgent && "font-medium text-warn",
              !deadline && "text-muted-2",
            )}
          >
            {deadline?.label ?? "No deadline stated"}
          </dd>
        </div>
      </dl>

      <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-4">
        <span
          className={cn(
            "truncate text-[13px] font-medium",
            pay.tone === "unknown" ? "text-muted-2" : "text-foreground/80",
          )}
          title={pay.detail ?? undefined}
        >
          {pay.label}
        </span>

        <Button size="sm" variant="secondary" asChild className="relative z-10">
          <a href={job.applicationUrl} target="_blank" rel="noopener noreferrer">
            {meta?.applyLabel ?? "Apply"}
            <ExternalLink />
          </a>
        </Button>
      </div>
    </article>
  );
}
