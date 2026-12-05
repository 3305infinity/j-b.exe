"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import {
  DEFAULT_FILTERS,
  countActiveFilters,
  parseFilters,
  parseSort,
  serializeFilters,
  type Filters,
  type SortKey,
} from "@/lib/filters";

/**
 * Filter state lives in the URL rather than React state, so any filtered view
 * can be linked, bookmarked, shared and restored on reload — and the landing
 * page can deep-link straight into a filtered Explore.
 *
 * Components using this must sit inside a <Suspense> boundary, because
 * `useSearchParams` opts the subtree into client-side rendering.
 */
export function useFilters() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const params = useMemo(
    () => new URLSearchParams(searchParams.toString()),
    [searchParams],
  );

  const filters = useMemo(() => parseFilters(params), [params]);
  const sort = useMemo(() => parseSort(params), [params]);
  const activeCount = useMemo(() => countActiveFilters(filters), [filters]);

  const push = useCallback(
    (next: Filters, nextSort: SortKey) => {
      const qs = serializeFilters(next, nextSort);
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname],
  );

  /** Merge a partial change into the current filters. */
  const setFilters = useCallback(
    (patch: Partial<Filters>) => push({ ...filters, ...patch }, sort),
    [filters, sort, push],
  );

  const setSort = useCallback(
    (nextSort: SortKey) => push(filters, nextSort),
    [filters, push],
  );

  /** Add or remove one value from an array-valued filter. */
  const toggleValue = useCallback(
    <K extends keyof Filters>(
      key: K,
      value: Filters[K] extends (infer U)[] ? U : never,
    ) => {
      const current = filters[key] as unknown[];
      const next = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value];
      push({ ...filters, [key]: next } as Filters, sort);
    },
    [filters, sort, push],
  );

  const reset = useCallback(() => {
    router.replace(pathname, { scroll: false });
  }, [router, pathname]);

  return {
    filters,
    sort,
    activeCount,
    setFilters,
    setSort,
    toggleValue,
    reset,
    isDefault: activeCount === 0 && sort === "relevance",
    DEFAULT_FILTERS,
  };
}
