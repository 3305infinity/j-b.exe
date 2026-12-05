"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";

import { fetcher, type JobCard, type JobsResponse } from "@/lib/api";
import { toDbEnum } from "@/lib/enums";

/**
 * Shared search state for the landing page and header.
 *
 * The provider owns the query and category the user is typing, and asks the
 * real search API for a small preview of matches. It holds no catalog of its
 * own — there is exactly one place jobs come from, and it is the server.
 *
 * `goToResults` hands the same query to Explore through the URL, so what the
 * preview showed is what the full page re-runs.
 */

const PREVIEW_LIMIT = 8;

interface SearchContextValue {
  query: string;
  setQuery: (q: string) => void;
  /** A UI type key such as "internship", or null for all. */
  kind: string | null;
  setKind: (k: string | null) => void;

  /** A short preview of real matches. Empty while loading or on failure. */
  results: JobCard[];
  /** Total matches on the server, not just the previewed page. */
  total: number;
  isLoading: boolean;
  error: Error | undefined;

  /** Navigates to /explore, carrying the current (or given) filter. */
  goToResults: (opts?: { query?: string; kind?: string | null }) => void;
}

const SearchContext = React.createContext<SearchContextValue | null>(null);

/** Builds the shared query string for both the preview and /explore. */
function buildParams(query: string, kind: string | null): URLSearchParams {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (kind) params.set("type", toDbEnum(kind));
  return params;
}

export function SearchProvider({ children }: { children: React.ReactNode }) {
  const [query, setQuery] = React.useState("");
  const [kind, setKind] = React.useState<string | null>(null);
  const [debounced, setDebounced] = React.useState("");

  // Typing should not fire a request per keystroke.
  React.useEffect(() => {
    const id = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(id);
  }, [query]);

  const params = buildParams(debounced, kind);
  params.set("limit", String(PREVIEW_LIMIT));

  // Only ask once there is something to ask about.
  const key =
    debounced.trim() || kind ? `/api/opportunities?${params.toString()}` : null;

  const { data, error, isLoading } = useSWR<JobsResponse>(key, fetcher, {
    keepPreviousData: true,
    revalidateOnFocus: false,
  });

  const router = useRouter();

  const goToResults = React.useCallback<SearchContextValue["goToResults"]>(
    (opts) => {
      const nextQuery = opts?.query !== undefined ? opts.query : query;
      const nextKind = opts?.kind !== undefined ? opts.kind : kind;

      const qs = buildParams(nextQuery, nextKind).toString();
      router.push(qs ? `/explore?${qs}` : "/explore");
    },
    [router, query, kind],
  );

  const value = React.useMemo<SearchContextValue>(
    () => ({
      query,
      setQuery,
      kind,
      setKind,
      results: data?.items ?? [],
      total: data?.pagination.total ?? 0,
      isLoading: Boolean(key) && isLoading,
      error: error as Error | undefined,
      goToResults,
    }),
    [query, kind, data, key, isLoading, error, goToResults],
  );

  return (
    <SearchContext.Provider value={value}>{children}</SearchContext.Provider>
  );
}

export function useSearch() {
  const ctx = React.useContext(SearchContext);
  if (!ctx) throw new Error("useSearch must be used within <SearchProvider>");
  return ctx;
}
