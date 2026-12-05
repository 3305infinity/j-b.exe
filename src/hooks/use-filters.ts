"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import {
  countActiveFilters,
  parseFilters,
  serializeFilters,
  type Filters,
} from "@/lib/explore-filters";

export {
  EMPTY_FILTERS,
  countActiveFilters,
  parseFilters,
  serializeFilters,
  type Filters,
} from "@/lib/explore-filters";

/**
 * Binds the filter state in `@/lib/explore-filters` to the address bar.
 *
 * Components using this must sit inside a <Suspense> boundary, because
 * `useSearchParams` opts the subtree into client rendering.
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
  const activeCount = useMemo(() => countActiveFilters(filters), [filters]);
  const queryString = useMemo(() => serializeFilters(filters), [filters]);

  const push = useCallback(
    (next: Filters) => {
      const qs = serializeFilters(next);
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname],
  );

  const setFilters = useCallback(
    (patch: Partial<Filters>) => push({ ...filters, ...patch }),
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
      push({ ...filters, [key]: next } as Filters);
    },
    [filters, push],
  );

  const reset = useCallback(() => {
    router.replace(pathname, { scroll: false });
  }, [router, pathname]);

  return {
    filters,
    activeCount,
    /** Ready to append to the API URL. */
    queryString,
    setFilters,
    toggleValue,
    reset,
  };
}
