"use client";

import * as React from "react";
import { Compass, Database, SearchX, SlidersHorizontal } from "lucide-react";

import { ActiveFilterChips } from "@/components/explore/active-filter-chips";
import { FilterPanel } from "@/components/explore/filter-panel";
import { OpportunityRow } from "@/components/explore/opportunity-row";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTitle, SheetContent } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import {
  EmptyState,
  OpportunityCardSkeleton,
  PageHeader,
} from "@/components/ui/surface";
import {
  useDebouncedField,
  useResetOnChange,
} from "@/hooks/use-debounced-field";
import { useFilters } from "@/hooks/use-filters";
import { SORTS, type SortKey } from "@/lib/filters";
import { getAllOpportunities, searchOpportunities } from "@/lib/repository";
import { TYPES } from "@/lib/taxonomy";
import { cn, pluralize } from "@/lib/utils";

const PAGE_SIZE = 8;

/** Search box that writes to the URL once typing settles. */
function SearchField() {
  const { filters, setFilters } = useFilters();

  const commit = React.useCallback(
    (q: string) => setFilters({ q }),
    [setFilters],
  );
  const [local, setLocal] = useDebouncedField(filters.q, commit);

  return (
    <Input
      type="search"
      value={local}
      onChange={(e) => setLocal(e.target.value)}
      placeholder="Search by role, company or skill…"
      aria-label="Search opportunities"
      className="h-11"
    />
  );
}

export function ExploreClient() {
  const { filters, sort, setSort, toggleValue, activeCount, reset } =
    useFilters();

  const [visible, setVisible] = React.useState(PAGE_SIZE);
  const [sheetOpen, setSheetOpen] = React.useState(false);

  // Read per render so the page fills in as soon as ingestion populates it.
  const total = getAllOpportunities().length;

  const results = React.useMemo(
    () => searchOpportunities(filters, sort),
    [filters, sort],
  );

  // Collapse back to one page whenever the result set changes.
  useResetOnChange(
    `${results.length}-${sort}-${activeCount}-${filters.q}`,
    () => setVisible(PAGE_SIZE),
  );

  const shown = results.slice(0, visible);

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Compass}
        title="Discover"
        description={
          total === 0
            ? "No sources are connected yet, so the catalog is empty. Filters and search are live and will work the moment listings are ingested."
            : `Search ${total} opportunities across ten categories. Filters stack, and the URL updates so you can bookmark or share any view.`
        }
      />

      {/* Search + sort */}
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="min-w-0 flex-1">
          <SearchField />
        </div>

        <div className="flex gap-2">
          <Button
            variant="secondary"
            className="h-11 lg:hidden"
            onClick={() => setSheetOpen(true)}
          >
            <SlidersHorizontal />
            Filters
            {activeCount > 0 && (
              <span className="rounded-md bg-brand/25 px-1.5 py-0.5 text-[11px] font-bold text-brand-sky">
                {activeCount}
              </span>
            )}
          </Button>

          <Select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
            aria-label="Sort results"
            className="h-11 w-full sm:w-[180px]"
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {/* Quick type chips */}
      <div className="scrollbar-none -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {TYPES.map((t) => {
          const active = filters.types.includes(t.type);
          const Icon = t.icon;
          return (
            <button
              key={t.type}
              type="button"
              onClick={() => toggleValue("types", t.type)}
              aria-pressed={active}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                active
                  ? "border-brand/50 bg-brand/20 text-foreground"
                  : "border-line bg-surface text-muted hover:border-brand/40 hover:text-foreground",
              )}
            >
              <Icon className={cn("size-3.5", active ? "" : t.accent)} />
              {t.label}
            </button>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-[272px_1fr]">
        {/* Desktop filters */}
        <aside className="hidden lg:block">
          <div className="sticky top-[88px] max-h-[calc(100vh-112px)] rounded-2xl border border-line bg-surface/50 p-4">
            <FilterPanel />
          </div>
        </aside>

        {/* Results */}
        <div className="min-w-0 space-y-4">
          <ActiveFilterChips />

          <p className="text-[13px] text-muted">
            <span className="font-semibold text-foreground">
              {results.length}
            </span>{" "}
            {pluralize(results.length, "result")}
            {activeCount > 0 && total > 0 && ` of ${total}`}
          </p>

          {results.length === 0 ? (
            <EmptyState
              icon={total === 0 ? Database : SearchX}
              title={
                total === 0
                  ? "The catalog is empty"
                  : "Nothing matches those filters"
              }
              description={
                total === 0
                  ? "No scraper adapters are registered yet. Once a source is connected and an ingestion run completes, listings appear here."
                  : "Loosen a filter or two — the stipend floor and graduation batch are the usual culprits."
              }
              action={
                activeCount > 0 ? (
                  <Button variant="secondary" onClick={reset}>
                    Clear all filters
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="space-y-3">
                {shown.map((o) => (
                  <OpportunityRow key={o.id} opportunity={o} />
                ))}
              </div>

              {visible < results.length && (
                <div className="flex justify-center pt-2">
                  <Button
                    variant="secondary"
                    onClick={() => setVisible((v) => v + PAGE_SIZE)}
                  >
                    Show {Math.min(PAGE_SIZE, results.length - visible)} more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Mobile filter sheet */}
      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent side="bottom" className="p-4 pt-10">
          <DialogTitle className="sr-only">Filters</DialogTitle>
          <FilterPanel onDone={() => setSheetOpen(false)} />
        </SheetContent>
      </Dialog>
    </div>
  );
}

/** Rendered while the client bundle and URL state resolve. */
export function ExploreSkeleton() {
  return (
    <div className="space-y-6">
      <PageHeader icon={Compass} title="Discover" />
      <div className="grid gap-6 lg:grid-cols-[272px_1fr]">
        <div className="hidden lg:block">
          <OpportunityCardSkeleton />
        </div>
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <OpportunityCardSkeleton key={i} />
          ))}
        </div>
      </div>
    </div>
  );
}
