"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, Bookmark, Clock, Trash2 } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { JobCard } from "@/components/explore/job-card";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import {
  EmptyState,
  OpportunityCardSkeleton,
  PageHeader,
  StatTile,
} from "@/components/ui/surface";
import { useSaved } from "@/hooks/use-saved";
import { describeDeadline } from "@/lib/api";
import { toTypeKey } from "@/lib/enums";
import { TYPE_META } from "@/lib/taxonomy";
import { cn, pluralize } from "@/lib/utils";

/**
 * The shortlist.
 *
 * Reads `/api/saved`, which returns the full job payload alongside each
 * bookmark, so this view never needs a second lookup. Sorting and the type
 * filter run locally — a shortlist is small by nature, so paginating it on
 * the server would cost a round trip to save nothing.
 */

type SortKey = "recent" | "deadline" | "title";

export function SavedView() {
  const { items, count, clearSaved, isLoading, error, refresh } = useSaved();
  const { toast } = useToast();

  const [type, setType] = React.useState<string>("all");
  const [sort, setSort] = React.useState<SortKey>("recent");

  // The API already returns newest-saved first, so that is the "recent" order.
  const filtered = items.filter((j) => type === "all" || j.type === type);

  const sorted = React.useMemo(() => {
    const list = [...filtered];
    if (sort === "title") {
      list.sort((a, b) => a.title.localeCompare(b.title));
    } else if (sort === "deadline") {
      // Listings with no stated deadline sort last rather than first — an
      // absent deadline is not an imminent one.
      list.sort((a, b) => {
        const left = a.deadline ? Date.parse(a.deadline) : Infinity;
        const right = b.deadline ? Date.parse(b.deadline) : Infinity;
        return left - right;
      });
    }
    return list;
  }, [filtered, sort]);

  const closingSoon = items.filter(
    (j) => describeDeadline(j.deadline)?.urgent,
  ).length;

  const presentTypes = Array.from(new Set(items.map((j) => j.type)));

  async function onClear() {
    const n = count;
    try {
      await clearSaved();
      toast("Shortlist cleared", `Removed ${n} saved ${pluralize(n, "item")}.`);
    } catch (e) {
      toast(
        "Could not clear",
        e instanceof Error ? e.message : "Please try again.",
      );
    }
  }

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader icon={Bookmark} title="Saved" />
        <EmptyState
          icon={AlertTriangle}
          title="Could not load your shortlist"
          description={error.message}
          action={
            <Button variant="secondary" onClick={() => refresh()}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <PageHeader icon={Bookmark} title="Saved" />
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <OpportunityCardSkeleton key={i} />
          ))}
        </div>
      </div>
    );
  }

  if (count === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          icon={Bookmark}
          title="Saved"
          description="Your shortlist. Nothing here yet."
        />
        <EmptyState
          icon={Bookmark}
          title="No saved opportunities"
          description="Tap the bookmark on any listing and it lands here, deadline and all — so nothing quietly expires in a forgotten tab."
          action={
            <Button asChild>
              <Link href="/explore">Browse opportunities</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Bookmark}
        title="Saved"
        description="Your shortlist, with deadlines attached so nothing slips."
        action={
          <Button variant="ghost" size="sm" onClick={onClear}>
            <Trash2 />
            Clear all
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Saved" value={count} icon={Bookmark} />
        <StatTile
          label="Closing within a week"
          value={closingSoon}
          icon={Clock}
          delta={
            closingSoon > 0
              ? "Worth doing first"
              : "Nothing with a stated deadline is due"
          }
          tone={closingSoon > 0 ? "warning" : "neutral"}
        />
        <StatTile label="Categories" value={presentTypes.length} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setType("all")}
          aria-pressed={type === "all"}
          className={cn(
            "rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
            type === "all"
              ? "border-brand/50 bg-brand/20 text-foreground"
              : "border-line bg-surface text-muted hover:text-foreground",
          )}
        >
          All ({items.length})
        </button>

        {presentTypes.map((t) => {
          const meta = TYPE_META[toTypeKey(t)];
          const Icon = meta?.icon;
          const n = items.filter((j) => j.type === t).length;
          const active = type === t;

          return (
            <button
              key={t}
              type="button"
              onClick={() => setType(active ? "all" : t)}
              aria-pressed={active}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                active
                  ? "border-brand/50 bg-brand/20 text-foreground"
                  : "border-line bg-surface text-muted hover:text-foreground",
              )}
            >
              {Icon && <Icon className="size-3.5" />}
              {meta?.label ?? t} ({n})
            </button>
          );
        })}

        <Select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          aria-label="Sort saved opportunities"
          className="ml-auto w-[170px]"
        >
          <option value="recent">Recently saved</option>
          <option value="deadline">Closing soonest</option>
          <option value="title">Title A–Z</option>
        </Select>
      </div>

      {sorted.length === 0 ? (
        <EmptyState
          icon={Bookmark}
          title="Nothing saved in that category"
          description="Switch the filter back to All, or save something from Discover."
          action={
            <Button variant="secondary" onClick={() => setType("all")}>
              Show all saved
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          {sorted.map((job) => (
            <JobCard key={job.id} job={job} />
          ))}
        </div>
      )}
    </div>
  );
}
