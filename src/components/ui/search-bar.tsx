"use client";

import * as React from "react";
import { CornerDownLeft, Search, X } from "lucide-react";

import { useSearch } from "@/components/providers/search-provider";
import { Button } from "@/components/ui/button";
import { OrgMark } from "@/components/ui/opportunity-card";
import { describeDeadline } from "@/lib/api";
import { toTypeKey } from "@/lib/enums";
import { TYPE_META } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

const PLACEHOLDER_TERMS = [
  "frontend engineer",
  "AI hackathon",
  "summer internship",
  "remote, Go, fintech",
  "scholarship, no essay",
  "competitive programming",
];

/** Types and deletes the sample terms behind the empty search input. */
function useTypedPlaceholder(active: boolean) {
  const [text, setText] = React.useState(PLACEHOLDER_TERMS[0]);

  React.useEffect(() => {
    if (!active) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let termIndex = 0;
    let charIndex = PLACEHOLDER_TERMS[0].length;
    let deleting = false;

    const id = window.setInterval(() => {
      const word = PLACEHOLDER_TERMS[termIndex];

      if (!deleting) {
        charIndex++;
        if (charIndex > word.length + 10) {
          deleting = true;
          charIndex = word.length;
        }
      } else {
        charIndex--;
        if (charIndex < 0) {
          deleting = false;
          termIndex = (termIndex + 1) % PLACEHOLDER_TERMS.length;
          charIndex = 0;
        }
      }

      setText(word.slice(0, Math.max(0, Math.min(charIndex, word.length))));
    }, 75);

    return () => window.clearInterval(id);
  }, [active]);

  return text;
}

export function SearchBar({
  className,
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  const { query, setQuery, results, total, isLoading, error, goToResults } =
    useSearch();

  const [focused, setFocused] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const placeholder = useTypedPlaceholder(!focused && query === "");
  const suggestions = React.useMemo(() => results.slice(0, 5), [results]);
  const open = focused && query.trim().length > 0;

  // Close the suggestion list when focus leaves the whole control.
  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setFocused(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const submit = (value: string) => {
    setFocused(false);
    inputRef.current?.blur();
    goToResults({ query: value });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setFocused(false);
      inputRef.current?.blur();
      return;
    }
    if (!open) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % Math.max(suggestions.length, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) =>
        i <= 0 ? suggestions.length - 1 : i - 1,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      const picked = suggestions[activeIndex];
      submit(picked ? picked.title : query);
    }
  };

  return (
    <div ref={rootRef} className={cn("relative w-full", className)}>
      <div
        className={cn(
          "relative flex items-center gap-2 rounded-2xl border bg-surface/90 backdrop-blur transition-[border-color,box-shadow]",
          compact ? "h-12 pl-3.5 pr-1.5" : "h-[60px] pl-5 pr-2",
          // A focus ring, not a halo. The old style stacked a 4px glow on
          // a 60px brand-coloured bloom, which is the look being removed.
          focused
            ? "border-brand/70 shadow-[0_0_0_3px_rgb(91_112_247/0.16)]"
            : "border-line-strong",
        )}
      >
        <Search
          className={cn(
            "shrink-0 text-muted-2 transition-colors",
            compact ? "size-4" : "size-[18px]",
            focused && "text-brand-sky",
          )}
        />

        <div className="relative min-w-0 flex-1">
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              // A new query invalidates the highlighted suggestion.
              setActiveIndex(-1);
            }}
            onFocus={() => setFocused(true)}
            onKeyDown={onKeyDown}
            aria-label="Search opportunities by role, company, skill or type"
            aria-expanded={open}
            aria-controls="search-suggestions"
            role="combobox"
            autoComplete="off"
            className={cn(
              "w-full bg-transparent text-foreground outline-none placeholder:text-transparent [&::-webkit-search-cancel-button]:appearance-none",
              compact ? "text-sm" : "text-[16px]",
            )}
          />

          {/* Animated placeholder sits behind the (transparent) real one. */}
          {query === "" && (
            <span
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-y-0 left-0 flex items-center truncate text-muted-2",
                compact ? "text-sm" : "text-[16px]",
              )}
            >
              {focused ? "Role, company, skill or type…" : placeholder}
              {!focused && (
                <i className="ml-0.5 inline-block h-[1.1em] w-0.5 animate-caret-blink bg-brand align-middle not-italic" />
              )}
            </span>
          )}
        </div>

        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="rounded-md p-1.5 text-muted-2 transition-colors hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        )}

        <Button
          size={compact ? "sm" : "md"}
          onClick={() => submit(query)}
          className={cn(!compact && "h-11 px-5")}
        >
          Search
        </Button>
      </div>

      {open && (
        <div
          id="search-suggestions"
          role="listbox"
          className="absolute left-0 right-0 top-[calc(100%+8px)] z-50 animate-pop overflow-hidden rounded-2xl border border-line-strong bg-surface-2/95 p-1.5 text-left shadow-[0_32px_80px_-24px_rgb(0_0_0/0.65)] backdrop-blur-xl"
        >
          {suggestions.length === 0 ? (
            <p className="px-3.5 py-4 text-sm text-muted">
              {/* Loading, failed and empty are three different answers. A
                  failed search must never read as "nothing found". */}
              {isLoading
                ? "Searching…"
                : error
                  ? "Search is unavailable right now."
                  : `No opportunities match “${query}”.`}
            </p>
          ) : (
            <>
              {suggestions.map((o, i) => {
                const meta = TYPE_META[toTypeKey(o.type)];
                const Icon = meta?.icon;
                const deadline = describeDeadline(o.deadline);
                return (
                  <button
                    key={o.id}
                    type="button"
                    role="option"
                    aria-selected={i === activeIndex}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => submit(o.title)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors",
                      i === activeIndex ? "bg-foreground/[0.07]" : "",
                    )}
                  >
                    <OrgMark mark={o.companyMark} className="size-9" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {o.title}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted">
                        {Icon && <Icon className="size-3" />}
                        {o.company}
                        {o.location ? ` · ${o.location}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-2">
                      {deadline?.label ?? ""}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => submit(query)}
                className="mt-1 flex w-full items-center justify-between gap-2 rounded-xl border-t border-line px-3.5 py-2.5 text-left text-xs text-muted transition-colors hover:text-foreground"
              >
                <span>
                  See all {total} matching{" "}
                  {total === 1 ? "opportunity" : "opportunities"}
                </span>
                <CornerDownLeft className="size-3.5" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
