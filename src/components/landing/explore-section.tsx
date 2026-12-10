"use client";

import * as React from "react";
import useSWR from "swr";
import { AlertTriangle, Flame, SearchX, X } from "lucide-react";

import { SectionHeading } from "@/components/landing/section-heading";
import { useSearch } from "@/components/providers/search-provider";
import { Button } from "@/components/ui/button";
import { OpportunityCard } from "@/components/ui/opportunity-card";
import { fetcher, type JobsResponse } from "@/lib/api";
import { toDbEnum, toTypeKey } from "@/lib/enums";
import { TYPES, TYPE_META } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

/**
 * The landing page's live preview of the catalog.
 *
 * Sorting happens on the server, and the only sorts offered are ones the data
 * supports. There is deliberately no "Trending" tab: nothing measures
 * engagement yet, so a trending badge would be decoration pretending to be a
 * signal.
 */

type SortKey = "recent" | "deadline";

const SORTS: { id: SortKey; label: string }[] = [
  { id: "recent", label: "Recently added" },
  { id: "deadline", label: "Closing soon" },
];

const PAGE = 6;

export function ExploreSection() {
  const { query, setQuery, kind, setKind } = useSearch();
  const [sort, setSort] = React.useState<SortKey>("recent");
  const [showAll, setShowAll] = React.useState(false);

  const limit = showAll ? PAGE * 3 : PAGE;

  const params = new URLSearchParams({ sort, limit: String(limit) });
  if (query.trim()) params.set("q", query.trim());
  if (kind) params.set("type", toDbEnum(kind));

  /*
   * The default view is India, because that is what this product is for
   * and these six cards are most people's first look at the catalog.
   *
   * The scope is dropped the moment someone types, though. Quietly holding
   * a country filter over a search would hide matches the person can see
   * they asked for, which is a worse failure than an unhelpful default.
   */
  const indiaFirst = !query.trim();
  if (indiaFirst) params.set("scope", "india");

  const { data, error, isLoading } = useSWR<JobsResponse>(
    `/api/opportunities?${params.toString()}`,
    fetcher,
    { keepPreviousData: true, revalidateOnFocus: false },
  );

  const items = data?.items ?? [];
  const total = data?.pagination.total ?? 0;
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
            title={
              indiaFirst ? (
                <>
                  Recently added{" "}
                  <em className="text-gradient-brand italic">in India</em>
                </>
              ) : (
                <>
                  Recently added and{" "}
                  <em className="text-gradient-brand italic">closing soon</em>
                </>
              )
            }
            description={
              indiaFirst
                ? "Live from the catalog, India first. Search to look worldwide, or open Discover for remote roles that are open to applicants in India."
                : "Live from the catalog, worldwide. Filter by category, sort by urgency, and save anything worth coming back to."
            }
          />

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
          {!error && (
            <span aria-live="polite">
              {isLoading && !data ? (
                "Loading…"
              ) : (
                <>
                  Showing{" "}
                  <span className="font-semibold text-foreground">
                    {items.length}
                  </span>{" "}
                  of {total}{" "}
                  {total === 1 ? "opportunity" : "opportunities"}
                </>
              )}
            </span>
          )}

          {query.trim() && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-2.5 py-1 transition-colors hover:text-foreground"
            >
              &ldquo;{query}&rdquo;
              <X className="size-3" />
            </button>
          )}

          {kind && (
            <button
              type="button"
              onClick={() => setKind(null)}
              className="inline-flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-2.5 py-1 transition-colors hover:text-foreground"
            >
              {TYPE_META[toTypeKey(toDbEnum(kind))]?.label ?? kind}
              <X className="size-3" />
            </button>
          )}
        </div>

        {/* Results */}
        {error ? (
          <div className="mt-10 grid place-items-center rounded-2xl border border-dashed border-line-strong bg-surface/50 px-6 py-16 text-center">
            <AlertTriangle className="size-7 text-muted-2" />
            <p className="mt-4 text-[15px] font-medium text-foreground">
              Could not load opportunities
            </p>
            <p className="mt-1.5 max-w-[380px] text-[13.5px] text-muted">
              {error instanceof Error ? error.message : "The request failed."}
            </p>
          </div>
        ) : isLoading && !data ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: PAGE }).map((_, i) => (
              <div
                key={i}
                className="h-[232px] animate-pulse rounded-2xl border border-line bg-surface/60"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="mt-10 grid place-items-center rounded-2xl border border-dashed border-line-strong bg-surface/50 px-6 py-16 text-center">
            <SearchX className="size-7 text-muted-2" />
            <p className="mt-4 text-[15px] font-medium text-foreground">
              {hasFilters
                ? "Nothing matches those filters"
                : "The catalog is empty"}
            </p>
            <p className="mt-1.5 max-w-[380px] text-[13.5px] text-muted">
              {hasFilters
                ? "Try a broader search, or clear the filters."
                : "No listings have been ingested yet. They will appear here as soon as a run completes."}
            </p>
            {hasFilters && (
              <Button
                variant="secondary"
                size="sm"
                className="mt-5"
                onClick={clearAll}
              >
                Clear filters
              </Button>
            )}
          </div>
        ) : (
          <>
            <div
              className={cn(
                "mt-6 grid gap-4 transition-opacity sm:grid-cols-2 lg:grid-cols-3",
                isLoading && "opacity-60",
              )}
            >
              {items.map((job, i) => (
                <OpportunityCard
                  key={job.id}
                  job={job}
                  className="animate-pop"
                  // Cheap stagger without pulling in a motion library.
                  style={{ animationDelay: `${Math.min(i, 8) * 40}ms` }}
                />
              ))}
            </div>

            {(data?.pagination.hasMore || showAll) && (
              <div className="mt-10 flex justify-center">
                <Button
                  variant="secondary"
                  onClick={() => setShowAll((v) => !v)}
                >
                  {showAll ? "Show fewer" : "Show more"}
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
