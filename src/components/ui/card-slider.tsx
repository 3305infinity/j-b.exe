"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A horizontally scrollable, snapping row of equal-height cards.
 *
 * Works with touch swipe and trackpad natively; the arrow buttons exist for
 * mouse users. Each child is wrapped in a fixed-width snap target, so slides
 * stay aligned regardless of their content height.
 */
export function CardSlider({
  children,
  label,
  slideClassName,
  className,
}: {
  children: React.ReactNode;
  /** Accessible name for the scrollable region. */
  label: string;
  slideClassName?: string;
  className?: string;
}) {
  const trackRef = React.useRef<HTMLDivElement>(null);

  const [canLeft, setCanLeft] = React.useState(false);
  const [canRight, setCanRight] = React.useState(false);
  const [progress, setProgress] = React.useState(0);

  // Measurements come from external-system callbacks (scroll + resize), which
  // is also what keeps this off React's "no setState in an effect" rule.
  React.useEffect(() => {
    const track = trackRef.current;
    if (!track) return;

    const update = () => {
      const max = track.scrollWidth - track.clientWidth;
      setCanLeft(track.scrollLeft > 4);
      setCanRight(track.scrollLeft < max - 4);
      setProgress(max > 0 ? track.scrollLeft / max : 0);
    };

    track.addEventListener("scroll", update, { passive: true });

    // Fires immediately on observe, giving the initial measurement.
    const observer = new ResizeObserver(update);
    observer.observe(track);

    return () => {
      track.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);

  const scrollByCards = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;

    const slide = track.firstElementChild as HTMLElement | null;
    const gap = parseFloat(getComputedStyle(track).columnGap || "16") || 16;
    const step = slide ? slide.offsetWidth + gap : track.clientWidth * 0.8;

    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    track.scrollBy({
      left: step * direction,
      behavior: reduced ? "auto" : "smooth",
    });
  };

  return (
    <div className={cn("relative", className)}>
      {/* Edge fades hint that there is more to either side. */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 z-10 w-16 bg-gradient-to-r from-background to-transparent transition-opacity duration-300",
          canLeft ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-0 right-0 z-10 w-16 bg-gradient-to-l from-background to-transparent transition-opacity duration-300",
          canRight ? "opacity-100" : "opacity-0",
        )}
      />

      <div
        ref={trackRef}
        role="region"
        aria-label={label}
        tabIndex={0}
        className="scrollbar-none flex snap-x snap-mandatory items-stretch gap-4 overflow-x-auto py-4 outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-4 focus-visible:ring-offset-background"
      >
        {React.Children.map(children, (child) => (
          <div
            className={cn(
              "w-[min(82vw,300px)] shrink-0 snap-start",
              slideClassName,
            )}
          >
            {child}
          </div>
        ))}
      </div>

      {/* Controls */}
      <div className="mt-5 flex items-center justify-between gap-5">
        <div
          className="h-1 flex-1 overflow-hidden rounded-full bg-foreground/[0.07]"
          role="presentation"
        >
          {/*
            A scroll indicator, not a feature. The brand gradient made a
            heavy coloured bar under every shelf that pulled the eye away
            from the listings it was describing; a muted thumb says the
            same thing and stays out of the way.
          */}
          <div
            className="h-full w-1/3 rounded-full bg-foreground/25 transition-transform duration-150"
            style={{ transform: `translateX(${progress * 200}%)` }}
          />
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => scrollByCards(-1)}
            disabled={!canLeft}
            aria-label="Scroll left"
            className="grid size-10 place-items-center rounded-full border border-line bg-surface text-muted transition-colors hover:border-line-strong hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronLeft className="size-[18px]" />
          </button>
          <button
            type="button"
            onClick={() => scrollByCards(1)}
            disabled={!canRight}
            aria-label="Scroll right"
            className="grid size-10 place-items-center rounded-full border border-line bg-surface text-muted transition-colors hover:border-line-strong hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronRight className="size-[18px]" />
          </button>
        </div>
      </div>
    </div>
  );
}
