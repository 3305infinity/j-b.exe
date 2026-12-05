"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { getAllOpportunities } from "@/lib/repository";
import { TYPE_META } from "@/lib/taxonomy";
import type { Opportunity, OpportunityType } from "@/lib/types";

interface SearchContextValue {
  query: string;
  setQuery: (q: string) => void;
  kind: OpportunityType | null;
  setKind: (k: OpportunityType | null) => void;
  /** Demo dataset narrowed by the current query + category. */
  results: Opportunity[];
  /** Navigates to /explore, carrying the current (or given) filter. */
  goToResults: (opts?: {
    query?: string;
    kind?: OpportunityType | null;
  }) => void;
}

const SearchContext = React.createContext<SearchContextValue | null>(null);

/** Matches a query against the fields a person would reasonably type. */
export function matchesQuery(o: Opportunity, q: string): boolean {
  if (!q.trim()) return true;
  const haystack = [
    o.title,
    o.company,
    o.location,
    o.mode,
    o.stipendLabel,
    TYPE_META[o.type].label,
    ...o.skills,
  ]
    .join(" ")
    .toLowerCase();

  // Every whitespace-separated term must appear somewhere.
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term));
}

export function SearchProvider({ children }: { children: React.ReactNode }) {
  const [query, setQuery] = React.useState("");
  const [kind, setKind] = React.useState<OpportunityType | null>(null);

  const results = React.useMemo(
    () =>
      getAllOpportunities().filter(
        (o) => (!kind || o.type === kind) && matchesQuery(o, query),
      ),
    [query, kind],
  );

  const router = useRouter();

  const goToResults = React.useCallback<SearchContextValue["goToResults"]>(
    (opts) => {
      const nextQuery = opts?.query !== undefined ? opts.query : query;
      const nextKind = opts?.kind !== undefined ? opts.kind : kind;

      const params = new URLSearchParams();
      if (nextQuery.trim()) params.set("q", nextQuery.trim());
      if (nextKind) params.set("type", nextKind);

      const qs = params.toString();
      router.push(qs ? `/explore?${qs}` : "/explore");
    },
    [router, query, kind],
  );

  const value = React.useMemo(
    () => ({ query, setQuery, kind, setKind, results, goToResults }),
    [query, kind, results, goToResults],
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
