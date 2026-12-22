"use client";

import * as React from "react";
import useSWR from "swr";
import {
  AlertTriangle,
  Compass,
  Database,
  SearchX,
  SlidersHorizontal,
} from "lucide-react";

import { ActiveFilterChips } from "@/components/explore/active-filter-chips";
import { FilterPanel } from "@/components/explore/filter-panel";
import { CategoryNav } from "@/components/explore/category-nav";
import { JobCard } from "@/components/explore/job-card";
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
import { useFilters, type Filters } from "@/hooks/use-filters";
import { useSlowLoad } from "@/hooks/use-slow-load";
import { fetcher, type JobsResponse } from "@/lib/api";
import { cn, pluralize } from "@/lib/utils";

/**
 * Explore.
 *
 * Every listing comes from `/api/opportunities`, which filters and paginates
 * in SQL — the browser never downloads the catalog. A failed request is shown
 * as a failed request; there is no placeholder data to fall back to, because a
 * fabricated listing is worse than an error message.
 */

const PAGE_SIZE = 20;

/** Search box that writes to the URL once typing settles. */
function SearchField() {
  const { filters, setFilters } = useFilters();

  const commit = React.useCallback(
    (q: string) => setFilters({ q }),
    [setFilters],
  );
  const [local, setLocal] = useDebouncedField(filters.q, commit, 350);

  return (
    <Input
      type="search"
      value={local}
      onChange={(e) => setLocal(e.target.value)}
      placeholder="Search by role, company or location…"
      aria-label="Search opportunities"
      className="h-11"
    />
  );
}

export function ExploreClient() {
  const { filters, queryString, activeCount, reset, setFilters } =
    useFilters();

  const [limit, setLimit] = React.useState(PAGE_SIZE);
  const [sheetOpen, setSheetOpen] = React.useState(false);

  const hasQuery = filters.q.trim().length > 0;

  /*
   * Clearing the search must not strand the sort on `relevance`.
   *
   * The server needs a query to rank against and falls back to `recent`
   * without one, so leaving "Most relevant" selected would show a sort
   * that is not the sort in effect. This puts the control back in step
   * with what the results are actually ordered by.
   */
  React.useEffect(() => {
    if (!hasQuery && filters.sort === "relevance") {
      setFilters({ sort: "recent" });
    }
  }, [hasQuery, filters.sort, setFilters]);

  // Collapse back to the first page whenever the query changes, so "show more"
  // never carries an old page count into a new search.
  useResetOnChange(queryString, () => setLimit(PAGE_SIZE));

  const url = `/api/opportunities?${queryString}${
    queryString ? "&" : ""
  }limit=${limit}&facets=true`;

  const { data, error, isLoading, isValidating, mutate } = useSWR<JobsResponse>(
    url,
    fetcher,
    { keepPreviousData: true, revalidateOnFocus: false },
  );

  const items = data?.items ?? [];
  const total = data?.pagination.total ?? 0;
  const hasMore = data?.pagination.hasMore ?? false;
  /** The search hit its ranking ceiling: `total` is a slice, not a total. */
  const truncated = data?.pagination.searchTruncated ?? false;

  // Only on the very first load. A filter change keeps the previous list
  // visible and dimmed instead of flashing an empty page.
  const showSkeleton = isLoading && !data;
  const refreshing = isValidating && Boolean(data);

  /*
   * A request that hangs produces no error, so without this the skeleton
   * is the final state of the page and "Searching…" is a promise nothing
   * ever keeps. After eight seconds the page says so and offers a retry —
   * it does not claim the request failed, because it has not.
   */
  const slow = useSlowLoad(showSkeleton || refreshing);

  return (
    <div className="space-y-6">
      {/*
        The provenance note that used to sit here was true and in the
        way — two sentences of methodology above a search box, on every
        visit. It belongs on /sources, which is linked from the footer
        and says the same thing at length.
      */}
      <PageHeader icon={Compass} title="Discover opportunities" />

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
            value={filters.sort}
            onChange={(e) =>
              setFilters({ sort: e.target.value as Filters["sort"] })
            }
            aria-label="Sort results"
            className="h-11 w-full sm:w-[180px]"
          >
            {/*
              Only with something to be relevant to. Ranking an unfiltered
              catalogue by relevance is meaningless, so the option is not
              offered — and the effect below returns anyone already on it
              to `recent` when they clear the search, rather than leaving
              a selected sort the server quietly ignores.
            */}
            {hasQuery && <option value="relevance">Most relevant</option>}
            {/*
              "Recently seen" described an older ordering by `lastSeenAt`
              — when our crawler last saw the posting, which says nothing
              a reader cares about and let a years-old listing sit at the
              top. It now orders by the employer's own `postedAt`, so the
              label says so.
            */}
            <option value="recent">Recently posted</option>
            <option value="deadline">Closing soonest</option>
            <option value="title">Title A–Z</option>
          </Select>
        </div>
      </div>

      {/* Five categories, then the subtypes of whichever is open. */}
      <CategoryNav facets={data?.facets} />

      {/*
        The highlight shelves are not here. They live on the landing page,
        which is where somebody is still deciding what to look at; Discover
        is where they have already decided, and the catalogue should be the
        first thing on it rather than something below a set of shelves.

        This is the same objection the note below records about the
        carousels, reached again from the other direction.
      */}

      {/*
        The curated shelves used to sit here, on the unfiltered view: ten
        horizontal carousels, each with its own scroll bar, its own "See
        all", and four clipped cards. They pushed the actual catalogue a
        full screen-height down the page, so the default answer to "show
        me opportunities" was "scroll".

        They are gone. One vertical list, below, is the page. Everything
        the shelves offered — India first, internships, closing soon — is
        a filter, and filters live in the URL, so those views are still
        reachable and now shareable.
      */}
      <div className="grid gap-6 lg:grid-cols-[272px_1fr]">
        {/* Desktop filters */}
        <aside className="hidden lg:block">
          {/*
            A definite height, not a max-height.

            FilterPanel is `h-full flex-col` with a `flex-1 overflow-y-auto`
            body. Against a parent that only had `max-height`, `h-full`
            resolves to auto, so the body had no height to scroll inside —
            it simply grew past the box and the rest of the filters were
            unreachable. Giving the wrapper a real height and making it a
            flex column is what lets the inner scroll region exist.
          */}
          <div className="sticky top-[88px] flex h-[calc(100vh-112px)] flex-col rounded-2xl border border-line bg-surface/50 p-4">
            <FilterPanel facets={data?.facets} />
          </div>
        </aside>

        {/* Results */}
        <div className="min-w-0 space-y-4">
          <ActiveFilterChips facets={data?.facets} />

          {!error && (
            <p className="text-[13px] text-muted" aria-live="polite">
              {showSkeleton ? (
                slow ? (
                  "Still searching — this is taking longer than usual."
                ) : (
                  "Searching…"
                )
              ) : (
                <>
                  {/*
                    When the full-text search hits its id ceiling, `total`
                    is the size of the best-ranked slice and not of every
                    match. Saying "1,000 opportunities" there would tell the
                    reader their search was exhaustive when it was not, so
                    the wording changes rather than the number.
                  */}
                  {truncated ? "The " : ""}
                  <span className="font-semibold text-foreground">
                    {total.toLocaleString("en-IN")}
                  </span>{" "}
                  {truncated
                    ? "best matches"
                    : pluralize(total, "opportunity", "opportunities")}
                  {activeCount > 0 && " matching your filters"}
                  {refreshing && (
                    <span className="ml-2 text-muted-2">updating…</span>
                  )}
                </>
              )}
            </p>
          )}

          {/*
            Spelled out below the count rather than squeezed into it: the
            reader needs to know both that there are more and what to do
            about it.
          */}
          {!error && !showSkeleton && truncated && (
            <p className="text-[12.5px] leading-relaxed text-muted-2">
              This search matched more than we rank in one pass, so these are
              the closest {total.toLocaleString("en-IN")} — not the whole
              catalog. Add a filter, or use a more specific phrase, to narrow
              it.
            </p>
          )}

          {error && (
            <EmptyState
              icon={AlertTriangle}
              title="Could not load opportunities"
              description={
                error instanceof Error
                  ? error.message
                  : "The search request failed."
              }
              action={
                <Button variant="secondary" onClick={() => mutate()}>
                  Try again
                </Button>
              }
            />
          )}

          {/*
            A way out of a load that is not going to finish. Offered
            alongside the skeleton rather than replacing it, because the
            request may still land — this adds an option, it does not
            declare a failure.
          */}
          {slow && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-foreground/[0.03] p-3.5 text-[12.5px] text-muted"
            >
              <span className="min-w-0 flex-1">
                The search has not come back yet. Your connection may be slow,
                or the server may be busy.
              </span>
              <Button size="sm" variant="secondary" onClick={() => mutate()}>
                Retry
              </Button>
            </div>
          )}

          {showSkeleton && (
            <div className="space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <OpportunityCardSkeleton key={i} />
              ))}
            </div>
          )}

          {!error && !showSkeleton && items.length === 0 && (
            <EmptyState
              icon={activeCount > 0 ? SearchX : Database}
              title={
                activeCount > 0
                  ? "Nothing matches those filters"
                  : "No opportunities yet"
              }
              description={
                activeCount > 0
                  ? "Try loosening one — the stipend floor and graduation batch are the usual culprits. A listing that never stated a requirement is left out of a filter on it, rather than guessed at."
                  : "The catalog is empty. Listings appear here automatically once an ingestion run completes."
              }
              action={
                activeCount > 0 ? (
                  <Button variant="secondary" onClick={reset}>
                    Clear all filters
                  </Button>
                ) : undefined
              }
            />
          )}

          {items.length > 0 && (
            <>
              <div
                className={cn(
                  "space-y-3 transition-opacity",
                  refreshing && "opacity-60",
                )}
              >
                {items.map((job) => (
                  <JobCard key={job.id} job={job} />
                ))}
              </div>

              {hasMore && (
                <div className="flex justify-center pt-2">
                  <Button
                    variant="secondary"
                    disabled={isValidating}
                    onClick={() => setLimit((v) => v + PAGE_SIZE)}
                  >
                    {isValidating
                      ? "Loading…"
                      : `Show ${Math.min(PAGE_SIZE, total - items.length)} more`}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Mobile filter sheet */}
      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent side="bottom" className="h-[85vh] p-4 pt-10">
          <DialogTitle className="sr-only">Filters</DialogTitle>
          {/* min-h-0 so the panel can shrink and scroll inside the sheet
              rather than pushing past its bottom edge. */}
          <div className="flex min-h-0 flex-1 flex-col">
            <FilterPanel
              facets={data?.facets}
              onDone={() => setSheetOpen(false)}
            />
          </div>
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
