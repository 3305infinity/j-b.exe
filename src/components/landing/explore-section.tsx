"use client";

import * as React from "react";
import { Flame, SearchX, X } from "lucide-react";

import { SectionHeading } from "@/components/landing/section-heading";
import { useSearch } from "@/components/providers/search-provider";
import { Button } from "@/components/ui/button";
import { OpportunityCard } from "@/components/ui/opportunity-card";
import { getAllOpportunities } from "@/lib/repository";
import { TYPES, TYPE_META } from "@/lib/taxonomy";
import type { Opportunity } from "@/lib/types";
import { cn } from "@/lib/utils";

type SortKey = "trending" | "recent" | "closing";

const SORTS: { id: SortKey; label: string }[] = [
  { id: "trending", label: "Trending" },
  { id: "recent", label: "Recently added" },
  { id: "closing", label: "Closing soon" },
];

function sortOpportunities(list: Opportunity[], key: SortKey): Opportunity[] {
  // Newest first — a smaller "days ago" means more recent.
  const byPosted = (a: Opportunity, b: Opportunity) =>
    a.postedDaysAgo - b.postedDaysAgo;

  switch (key) {
    case "recent":
      return [...list].sort(byPosted);
    case "closing":
      return [...list].sort((a, b) => a.deadlineInDays - b.deadlineInDays);
    case "trending":
    default:
      return [...list].sort(
        (a, b) => Number(!!b.trending) - Number(!!a.trending) || byPosted(a, b),
      );
  }
}

export function ExploreSection() {
  const { query, setQuery, kind, setKind, results } = useSearch();
  const [sort, setSort] = React.useState<SortKey>("trending");
  const [showAll, setShowAll] = React.useState(false);

  const TOTAL = getAllOpportunities().length;

  const sorted = React.useMemo(
    () => sortOpportunities(results, sort),
    [results, sort],
  );

  const visible = showAll ? sorted : sorted.slice(0, 6);
  const hasFilters = query.trim().length > 0 || kind !== null;

  const clearAll = () => {
    setQuery("");
    setKind(null);
  };

  return (
    <section id="explore" className="relative border-t border-line py-20 sm:py-24">
      <div className="mx-auto max-w-[1180px] px-5">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
          <SectionHeading
            eyebrow="Explore"
            icon={Flame}
            title="Trending and recently added"
            description="What's moving right now. Filter by category, sort by urgency, and save anything worth coming back to."
          />

          {/* Sort tabs */}
          <div
            role="tablist"
            aria-label="Sort opportunities"
            className="flex shrink-0 gap-1 self-start rounded-xl border border-line bg-surface p-1 lg:self-auto"
          >
            {SORTS.map((s) => (
              <button
                key={s.id}
                role="tab"
                aria-selected={sort === s.id}
                onClick={() => setSort(s.id)}
                className={cn(
                  "rounded-lg px-3.5 py-2 text-[13px] font-medium transition-colors",
                  sort === s.id
                    ? "bg-foreground/[0.08] text-foreground"
                    : "text-muted hover:text-foreground",
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {/* Category filters */}
        <div className="scrollbar-none mt-8 flex gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setKind(null)}
            aria-pressed={kind === null}
            className={cn(
              "shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors",
              kind === null
                ? "border-brand/50 bg-brand/20 text-foreground"
                : "border-line bg-surface text-muted hover:text-foreground",
            )}
          >
            All
          </button>

          {TYPES.map((c) => {
            const Icon = c.icon;
            const active = kind === c.type;
            return (
              <button
                key={c.type}
                type="button"
                onClick={() => setKind(active ? null : c.type)}
                aria-pressed={active}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors",
                  active
                    ? "border-brand/50 bg-brand/20 text-foreground"
                    : "border-line bg-surface text-muted hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" />
                {c.label}
              </button>
            );
          })}
        </div>

        {/* Active filter summary */}
        <div className="mt-6 flex flex-wrap items-center gap-3 text-[13px] text-muted">
          <span>
            Showing{" "}
            <span className="font-semibold text-foreground">
              {visible.length}
            </span>{" "}
            of {sorted.length}{" "}
            {sorted.length === 1 ? "opportunity" : "opportunities"}
            {sorted.length !== TOTAL && ` of ${TOTAL}`}
          </span>

          {query.trim() && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-2.5 py-1 transition-colors hover:text-foreground"
            >
              “{query}”
              <X className="size-3" />
            </button>
          )}

          {kind && (
            <button
              type="button"
              onClick={() => setKind(null)}
              className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-2.5 py-1 transition-colors hover:text-foreground"
            >
              {TYPE_META[kind].label}
              <X className="size-3" />
            </button>
          )}
        </div>

        {/* Results */}
        {sorted.length === 0 ? (
          <div className="mt-10 grid place-items-center rounded-2xl border border-dashed border-line-strong bg-surface/50 px-6 py-16 text-center">
            <SearchX className="size-7 text-muted-2" />
            <p className="mt-4 text-[15px] font-medium text-foreground">
              Nothing in the sample set matches those filters
            </p>
            <p className="mt-1.5 max-w-[380px] text-[13.5px] text-muted">
              {TOTAL === 0
                ? "No sources are connected yet, so there is nothing to show. Listings will appear here once ingestion runs."
                : "Try a broader search, or clear the filters."}
            </p>
            <Button variant="secondary" size="sm" className="mt-5" onClick={clearAll}>
              Clear filters
            </Button>
          </div>
        ) : (
          <>
            <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {visible.map((o, i) => (
                <OpportunityCard
                  key={o.id}
                  opportunity={o}
                  className="animate-pop"
                  // Cheap stagger without pulling in a motion library.
                  style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}
                />
              ))}
            </div>

            {sorted.length > 6 && (
              <div className="mt-10 flex justify-center">
                <Button
                  variant="secondary"
                  onClick={() => setShowAll((v) => !v)}
                >
                  {showAll
                    ? "Show fewer"
                    : `Show all ${sorted.length} opportunities`}
                </Button>
              </div>
            )}

            {hasFilters && (
              <div className="mt-5 flex justify-center">
                <button
                  type="button"
                  onClick={clearAll}
                  className="text-[13px] text-muted-2 underline-offset-4 transition-colors hover:text-foreground hover:underline"
                >
                  Clear all filters
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
