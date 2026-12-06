"use client";

import * as React from "react";

import { useFilters } from "@/hooks/use-filters";
import type { Facets } from "@/lib/api";
import {
  CATEGORIES,
  categoryForSelection,
  categoryTypes,
  subtypesForSelection,
} from "@/lib/categories";
import { toDbEnum } from "@/lib/enums";
import { TYPE_META } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

/**
 * Two rows: five categories, then the subtypes of whichever is active.
 *
 * Selecting a category writes its whole type list into the URL —
 * `?type=HACKATHON,BUILDATHON,COMPETITION` — which the existing filter layer
 * already understands. No new query parameter, no migration, and every link
 * that was shareable before still is.
 *
 * The subtype row only appears once a category is in play. Showing all ten
 * types up front was the fragmentation this replaces; showing the three that
 * matter *after* someone has said "jobs" is useful rather than noisy.
 *
 * Counts come from the server's facets. A category with no listings is still
 * shown — unlike a shelf, a navigation control that vanishes is worse than
 * one that reads zero, because its absence is indistinguishable from a bug.
 */
export function CategoryNav({ facets }: { facets?: Facets }) {
  const { filters, setFilters, toggleValue } = useFilters();

  const activeCategory = categoryForSelection(filters.types);
  const openCategory = activeCategory ?? subtypesForSelection(filters.types);

  /** Real counts only. Undefined means "not loaded", never zero. */
  const countFor = React.useCallback(
    (dbTypes: string[]): number | undefined => {
      if (!facets) return undefined;
      return dbTypes.reduce((sum, t) => {
        const hit = facets.types.find((f) => f.value === t);
        return sum + (hit?.count ?? 0);
      }, 0);
    },
    [facets],
  );

  return (
    <div className="space-y-2.5">
      {/* Categories */}
      <div
        role="tablist"
        aria-label="Opportunity categories"
        className="scrollbar-none -mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={filters.types.length === 0}
          onClick={() => setFilters({ types: [] })}
          className={cn(
            "shrink-0 rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium transition-colors",
            filters.types.length === 0
              ? "border-brand/50 bg-brand/20 text-foreground"
              : "border-line bg-surface text-muted hover:border-brand/40 hover:text-foreground",
          )}
        >
          Everything
        </button>

        {CATEGORIES.map((category) => {
          const types = categoryTypes(category);
          const active = activeCategory?.id === category.id;
          const Icon = category.icon;
          const count = countFor(types);

          return (
            <button
              key={category.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={category.description}
              onClick={() => setFilters({ types: active ? [] : types })}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium transition-colors",
                active
                  ? "border-brand/50 bg-brand/20 text-foreground"
                  : "border-line bg-surface text-muted hover:border-brand/40 hover:text-foreground",
              )}
            >
              <Icon className={cn("size-3.5", active ? "" : category.accent)} />
              {category.label}
              {count !== undefined && count > 0 && (
                <span className="text-[11px] text-muted-2">{count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Subtypes of the open category */}
      {openCategory && openCategory.types.length > 1 && (
        <div className="scrollbar-none -mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1">
          <span className="shrink-0 text-[11.5px] text-muted-2">
            Narrow to
          </span>

          {openCategory.types.map((type) => {
            const value = toDbEnum(type);
            const meta = TYPE_META[type];
            // Active only when this subtype is selected on its own — with the
            // whole category selected, nothing is narrowed yet.
            const active =
              filters.types.includes(value) && !activeCategory;
            const count = countFor([value]);

            return (
              <button
                key={type}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (activeCategory) {
                    // Narrowing from the whole category to just this one.
                    setFilters({ types: [value] });
                  } else {
                    toggleValue("types", value);
                  }
                }}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] transition-colors",
                  active
                    ? "border-brand/50 bg-brand/20 text-foreground"
                    : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                )}
              >
                {meta?.label ?? type}
                {count !== undefined && count > 0 && (
                  <span className="text-[10.5px] text-muted-2">{count}</span>
                )}
              </button>
            );
          })}

          {!activeCategory && (
            <button
              type="button"
              onClick={() =>
                setFilters({ types: categoryTypes(openCategory) })
              }
              className="shrink-0 text-[11.5px] text-muted-2 underline-offset-4 hover:text-foreground hover:underline"
            >
              All {openCategory.label.toLowerCase()}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
