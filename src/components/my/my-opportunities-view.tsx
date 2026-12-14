"use client";

import * as React from "react";
import Link from "next/link";
import {
  Ban,
  Check,
  CircleHelp,
  Compass,
  Eye,
  Info,
  RotateCcw,
  Sparkles,
  Undo2,
} from "lucide-react";

import { JobCard } from "@/components/explore/job-card";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import {
  EmptyState,
  OpportunityCardSkeleton,
  PageHeader,
} from "@/components/ui/surface";
import {
  useMyOpportunities,
  type Bucket,
  type MyOpportunityItem,
} from "@/hooks/use-my-opportunities";
import { cn, pluralize } from "@/lib/utils";

/**
 * My Opportunities.
 *
 * **One list.** The buckets are filter chips and a label on each card, not
 * rails — every opportunity appears exactly once, in the bucket that
 * reflects the strongest thing the user did with it. A saved internship
 * that also matches your branch and closes on Friday is one card, not
 * three.
 *
 * The chips filter in place rather than scrolling to a section, so the
 * count on a chip and the number of cards below it always agree.
 */

const VERDICT_STYLE: Record<
  string,
  { label: string; className: string; icon: typeof Check }
> = {
  ELIGIBLE: {
    label: "You meet the stated requirements",
    className: "border-ok/30 bg-ok/10 text-ok",
    icon: Check,
  },
  PROBABLY_ELIGIBLE: {
    label: "Nothing stated blocks you",
    className: "border-line-strong bg-foreground/[0.04] text-muted",
    icon: Check,
  },
  INSUFFICIENT_INFO: {
    label: "Not enough information to tell",
    className: "border-warn/30 bg-warn/10 text-warn",
    icon: CircleHelp,
  },
  INELIGIBLE: {
    label: "You do not meet a stated requirement",
    className: "border-bad/30 bg-bad/10 text-bad",
    icon: Ban,
  },
};

function MatchNote({ item }: { item: MyOpportunityItem }) {
  const match = item.match;
  const hasReasons = item.reasons.length > 0;

  if (!match && !hasReasons) return null;

  const style = match ? VERDICT_STYLE[match.verdict] : null;

  return (
    <div className="mt-2 space-y-1.5">
      {style && match && (
        <div
          className={cn(
            "inline-flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12.5px] leading-snug",
            style.className,
          )}
        >
          <style.icon className="mt-[1px] size-3.5 shrink-0" />
          <span>
            <span className="font-medium">{style.label}.</span>{" "}
            {/*
              The engine's own summary, verbatim. It names the criterion
              and what was missing, which is the whole point — a verdict
              without its reason is a number with a mood.
            */}
            <span className="opacity-90">{match.summary}</span>
          </span>
        </div>
      )}

      {hasReasons && (
        <ul className="space-y-0.5 text-[12.5px] leading-snug text-muted">
          {item.reasons.slice(0, 3).map((reason) => (
            <li key={reason} className="flex items-start gap-1.5">
              <Sparkles className="mt-[2px] size-3 shrink-0 text-brand-sky" />
              <span>{reason}</span>
            </li>
          ))}
        </ul>
      )}

      {match && match.missingProfileFields.length > 0 && (
        <p className="text-[12px] text-muted-2">
          Add your {match.missingProfileFields.join(", ")} to your{" "}
          <Link href="/profile" className="underline hover:text-foreground">
            profile
          </Link>{" "}
          and this becomes a definite answer.
        </p>
      )}
    </div>
  );
}

export function MyOpportunitiesView() {
  const {
    items,
    buckets,
    excluded,
    dismissedCount,
    profileIsEmpty,
    isLoading,
    error,
    act,
    refresh,
  } = useMyOpportunities();

  const { toast } = useToast();

  const [filter, setFilter] = React.useState<Bucket | "ALL">("ALL");
  const [showExcluded, setShowExcluded] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);

  const visible = items.filter((i) => filter === "ALL" || i.bucket === filter);
  const active = buckets.filter((b) => b.count > 0);

  async function onAct(
    id: string,
    action: "dismiss" | "applied" | "interested",
    title: string,
  ) {
    setBusy(id);
    try {
      await act(id, action);
      toast(
        action === "dismiss"
          ? "Hidden"
          : action === "applied"
            ? "Marked as applied"
            : "Marked as interested",
        action === "dismiss"
          ? `${title} will not appear in your list or your alerts.`
          : `${title} is in your pipeline.`,
      );
    } catch (e) {
      toast(
        "Could not save that",
        e instanceof Error ? e.message : "Please try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader title="My opportunities" icon={Sparkles} />
        <EmptyState
          icon={Info}
          title="Could not load your list"
          description="The request failed. This is usually temporary."
          action={
            <Button onClick={() => void refresh()}>
              <RotateCcw className="size-4" />
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="My opportunities"
        icon={Sparkles}
        description="Everything you have saved, applied to, viewed or been matched with — one list, each opportunity once."
        action={
          dismissedCount > 0 ? (
            <Link href="/my-opportunities/dismissed">
              <Button variant="ghost">
                <Undo2 className="size-4" />
                {dismissedCount} hidden
              </Button>
            </Link>
          ) : undefined
        }
      />

      {profileIsEmpty && (
        <div className="rounded-2xl border border-line-strong bg-surface/60 p-5">
          <p className="text-[14px] font-semibold text-foreground">
            Your profile has nothing to match on yet
          </p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">
            Tell us your batch, branch and skills and we can line real
            listings up against them. Until then this page can only show what
            you have saved or applied to.
          </p>
          <Link href="/profile" className="mt-4 inline-block">
            <Button>Fill in your profile</Button>
          </Link>
        </div>
      )}

      {active.length > 1 && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setFilter("ALL")}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition",
              filter === "ALL"
                ? "border-brand/40 bg-brand/10 text-brand-sky"
                : "border-line text-muted hover:text-foreground",
            )}
          >
            Everything {items.length}
          </button>

          {active.map((bucket) => (
            <button
              key={bucket.id}
              type="button"
              title={bucket.because}
              onClick={() => setFilter(bucket.id)}
              className={cn(
                "rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition",
                filter === bucket.id
                  ? "border-brand/40 bg-brand/10 text-brand-sky"
                  : "border-line text-muted hover:text-foreground",
              )}
            >
              {bucket.label} {bucket.count}
            </button>
          ))}
        </div>
      )}

      {/*
        The selection rule for whatever is on screen. A list whose criteria
        you cannot see is indistinguishable from an ad.
      */}
      {filter !== "ALL" && (
        <p className="text-[13px] leading-relaxed text-muted-2">
          {buckets.find((b) => b.id === filter)?.because}
        </p>
      )}

      {isLoading && (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <OpportunityCardSkeleton key={i} />
          ))}
        </div>
      )}

      {!isLoading && visible.length === 0 && (
        <EmptyState
          icon={Compass}
          title="Nothing here yet"
          description="Save something on Discover, or fill in your profile so we can match listings against it. New matches land here as they are ingested."
          action={
            <Link href="/explore">
              <Button>Browse opportunities</Button>
            </Link>
          }
        />
      )}

      <div className="space-y-3">
        {visible.map((item) => (
          <div key={item.id} className="group relative">
            <div className="mb-1.5 flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-line bg-foreground/[0.03] px-2 py-0.5 text-[11.5px] font-medium uppercase tracking-wide text-muted-2">
                {item.bucketLabel}
              </span>
              {item.isNew && (
                <span className="rounded-md border border-brand/30 bg-brand/10 px-2 py-0.5 text-[11.5px] font-medium text-brand-sky">
                  New
                </span>
              )}
              {item.stage && (
                <span className="rounded-md border border-line bg-foreground/[0.03] px-2 py-0.5 text-[11.5px] font-medium text-muted">
                  {item.stage.charAt(0) + item.stage.slice(1).toLowerCase()}
                </span>
              )}
              {item.viewedAt && item.bucket !== "RECENTLY_VIEWED" && (
                <span className="inline-flex items-center gap-1 text-[11.5px] text-muted-2">
                  <Eye className="size-3" />
                  Seen
                </span>
              )}
            </div>

            <JobCard job={item} />

            <MatchNote item={item} />

            <div className="mt-2 flex flex-wrap gap-2">
              {!item.stage && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy === item.id}
                  onClick={() => void onAct(item.id, "applied", item.title)}
                >
                  I applied
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy === item.id}
                onClick={() => void onAct(item.id, "dismiss", item.title)}
              >
                <Ban className="size-3.5" />
                Not interested
              </Button>
            </div>
          </div>
        ))}
      </div>

      {excluded.length > 0 && (
        <div className="rounded-2xl border border-line bg-surface/40 p-5">
          <button
            type="button"
            onClick={() => setShowExcluded((v) => !v)}
            className="text-[13.5px] font-medium text-muted hover:text-foreground"
          >
            {excluded.length} {pluralize(excluded.length, "listing")} left out
            because you do not meet a stated requirement
            {showExcluded ? " — hide" : " — show why"}
          </button>

          {showExcluded && (
            <ul className="mt-3 space-y-2">
              {excluded.map((e) => (
                <li key={e.id} className="text-[13px] leading-snug text-muted">
                  <span className="text-foreground">{e.title}</span> — {e.because}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
