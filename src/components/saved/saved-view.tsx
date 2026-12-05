"use client";

import * as React from "react";
import Link from "next/link";
import { Bookmark, Clock, Trash2 } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { OpportunityRow } from "@/components/explore/opportunity-row";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { EmptyState, PageHeader, StatTile } from "@/components/ui/surface";
import { useSaved } from "@/hooks/use-saved";
import { getOpportunities } from "@/lib/repository";
import { TYPE_META } from "@/lib/taxonomy";
import type { OpportunityType } from "@/lib/types";
import { cn, isUrgent, pluralize } from "@/lib/utils";

type SortKey = "recent" | "deadline" | "title";

export function SavedView() {
  const { saved, clearSaved, count } = useSaved();
  const { toast } = useToast();

  const [type, setType] = React.useState<OpportunityType | "all">("all");
  const [sort, setSort] = React.useState<SortKey>("recent");

  // `saved` is newest-first, so its order is the "recently saved" order.
  const all = getOpportunities(saved);

  const filtered = all.filter((o) => type === "all" || o.type === type);

  const sorted = [...filtered];
  if (sort === "deadline")
    sorted.sort((a, b) => a.deadlineInDays - b.deadlineInDays);
  else if (sort === "title")
    sorted.sort((a, b) => a.title.localeCompare(b.title));

  const closingSoon = all.filter((o) => isUrgent(o.deadlineInDays)).length;

  /** Types present in the shortlist, for the filter dropdown. */
  const presentTypes = Array.from(new Set(all.map((o) => o.type)));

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
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              clearSaved();
              toast("Shortlist cleared", `Removed ${count} saved ${pluralize(count, "item")}.`);
            }}
          >
            <Trash2 />
            Clear all
          </Button>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Saved" value={count} icon={Bookmark} />
        <StatTile
          label="Closing this week"
          value={closingSoon}
          icon={Clock}
          delta={closingSoon > 0 ? "Worth doing first" : "Nothing urgent"}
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
          All ({all.length})
        </button>

        {presentTypes.map((t) => {
          const meta = TYPE_META[t];
          const Icon = meta.icon;
          const n = all.filter((o) => o.type === t).length;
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
              <Icon className="size-3.5" />
              {meta.label} ({n})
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
          {sorted.map((o) => (
            <OpportunityRow key={o.id} opportunity={o} />
          ))}
        </div>
      )}
    </div>
  );
}
