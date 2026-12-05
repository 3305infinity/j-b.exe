"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Clock, Search } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { OrgMark } from "@/components/ui/opportunity-card";
import useSWR from "swr";

import {
  describeDeadline,
  fetcher,
  type JobsResponse,
} from "@/lib/api";
import { toDbEnum, toModeKey, toTypeKey } from "@/lib/enums";
import { MODE_LABEL, TYPES, TYPE_META } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

/**
 * Cmd/Ctrl+K search.
 *
 * Queries the real search API, debounced. A failed request says so instead of
 * rendering an empty list, because "no results" and "the search broke" lead a
 * user to opposite conclusions.
 */
export function GlobalSearch({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const router = useRouter();
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);

  const [debounced, setDebounced] = React.useState("");

  React.useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(id);
  }, [query]);

  const { data, error, isLoading } = useSWR<JobsResponse>(
    debounced ? `/api/opportunities?q=${encodeURIComponent(debounced)}&limit=7` : null,
    fetcher,
    { keepPreviousData: true, revalidateOnFocus: false },
  );

  const results = data?.items ?? [];

  const go = React.useCallback(
    (href: string) => {
      onOpenChange(false);
      setQuery("");
      router.push(href);
    },
    [onOpenChange, router],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!results.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(`/opportunities/${results[activeIndex].id}`);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showClose={false} className="overflow-hidden p-0">
        <DialogTitle className="sr-only">Search opportunities</DialogTitle>
        <DialogDescription className="sr-only">
          Search every listing by role, company, skill or type.
        </DialogDescription>

        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="size-[18px] shrink-0 text-muted-2" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search roles, companies, skills…"
            aria-label="Search opportunities"
            className="h-14 w-full bg-transparent text-[15px] text-foreground outline-none placeholder:text-muted-2"
          />
          <kbd className="hidden shrink-0 rounded border border-line px-1.5 py-0.5 text-[10.5px] text-muted-2 sm:block">
            ESC
          </kbd>
        </div>

        <div className="max-h-[52vh] overflow-y-auto p-2">
          {query.trim() === "" ? (
            <div className="px-2 py-3">
              <p className="px-1.5 pb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-2">
                Jump to a category
              </p>
              <div className="flex flex-wrap gap-1.5">
                {TYPES.map((t) => {
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.type}
                      type="button"
                      onClick={() => go(`/explore?type=${toDbEnum(t.type)}`)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1.5 text-[12.5px] text-muted transition-colors hover:border-brand/40 hover:text-foreground"
                    >
                      <Icon className={cn("size-3.5", t.accent)} />
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : results.length === 0 ? (
            <p className="px-3.5 py-8 text-center text-[13.5px] text-muted">
              {isLoading ? (
                <>Searching…</>
              ) : error ? (
                <>Search is unavailable right now. Please try again.</>
              ) : (
                <>
                  Nothing matches{" "}
                  <span className="font-medium text-foreground">
                    “{query}”
                  </span>
                  .
                </>
              )}
            </p>
          ) : (
            <>
              {results.map((o, i) => {
                const meta = TYPE_META[toTypeKey(o.type)];
                const Icon = meta?.icon;
                const mode = toModeKey(o.mode);
                const deadline = describeDeadline(o.deadline);
                return (
                  <button
                    key={o.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => go(`/opportunities/${o.id}`)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors",
                      i === activeIndex && "bg-foreground/[0.07]",
                    )}
                  >
                    <OrgMark mark={o.companyMark} className="size-9" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-foreground">
                        {o.title}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] text-muted">
                        {Icon && <Icon className="size-3 shrink-0" />}
                        {[o.company, mode ? MODE_LABEL[mode] : null, o.location]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <span
                      className={cn(
                        "flex shrink-0 items-center gap-1 text-[11.5px]",
                        deadline?.urgent ? "text-warn" : "text-muted-2",
                      )}
                    >
                      {deadline && <Clock className="size-3" />}
                      {deadline?.label ?? ""}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => go(`/explore?q=${encodeURIComponent(query)}`)}
                className="mt-1 flex w-full items-center justify-between gap-2 rounded-xl border-t border-line px-3.5 py-3 text-left text-[12.5px] text-muted transition-colors hover:text-foreground"
              >
                <span>See all matches in Explore</span>
                <ArrowRight className="size-3.5" />
              </button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Registers the Cmd/Ctrl+K shortcut and owns the dialog's open state. */
export function useGlobalSearch() {
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return { open, setOpen };
}
