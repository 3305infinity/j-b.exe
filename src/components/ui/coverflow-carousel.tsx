"use client";

import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A coverflow carousel: one slide held at the centre, its neighbours
 * shrunk, dimmed and tucked behind it.
 *
 * ## Why this is not the circular/orbit pattern
 *
 * The orbit layout that inspired this one carries small, inert tiles — a
 * title, a line of text, a tag — so overlapping them and fading the
 * outer ones to 30% costs nothing. Every slide here is a live opportunity
 * card with Apply, Track, save and vote controls on it. Three problems
 * follow, and each one decides a rule below:
 *
 * 1. **A dimmed card is still a clickable card.** A half-visible Apply
 *    button that opens somebody else's job posting is a real bug, not a
 *    cosmetic one, so every slide except the centred one is `inert` —
 *    unclickable, untabbable, and skipped by screen readers.
 * 2. **Autoplay fights intent.** A card that slides away while it is
 *    being read, or worse while it is being clicked, is hostile. Autoplay
 *    stops on hover, on focus anywhere inside, and is never started at
 *    all when the reader has asked for reduced motion.
 * 3. **Cards are tall and vary in height.** Absolute positioning would
 *    collapse the container, so the slides are stacked in one CSS grid
 *    cell instead: the container takes the height of the tallest slide
 *    and nothing jumps as the active one changes.
 */

export interface CoverflowSlide {
  id: string;
  /** Named for the controls and for assistive technology. */
  label: string;
  content: React.ReactNode;
}

/** How far a neighbour sits from the centre, as a fraction of slide width. */
const SIDE_SHIFT = 0.56;
/** Neighbours are drawn at most this many places from the centre. */
const VISIBLE_NEIGHBOURS = 1;

/** Shortest signed distance from `active` to `index` around the ring. */
function ringOffset(index: number, active: number, total: number): number {
  const raw = index - active;
  const half = total / 2;
  if (raw > half) return raw - total;
  if (raw < -half) return raw + total;
  return raw;
}

export function CoverflowCarousel({
  slides,
  label,
  autoPlayMs = 6000,
  className,
}: {
  slides: CoverflowSlide[];
  /** Names the whole carousel, e.g. the shelf title. */
  label: string;
  autoPlayMs?: number;
  className?: string;
}) {
  const [active, setActive] = React.useState(0);
  const [paused, setPaused] = React.useState(false);
  const reduceMotion = useReducedMotion();
  const total = slides.length;

  const go = React.useCallback(
    (to: number) => setActive(((to % total) + total) % total),
    [total],
  );
  const next = React.useCallback(() => go(active + 1), [active, go]);
  const previous = React.useCallback(() => go(active - 1), [active, go]);

  /*
   * Autoplay. Held still while the reader is hovering or focused inside,
   * and never started for a single slide or under reduced motion.
   */
  React.useEffect(() => {
    if (paused || reduceMotion || total < 2 || autoPlayMs <= 0) return;
    const timer = setInterval(() => setActive((i) => (i + 1) % total), autoPlayMs);
    return () => clearInterval(timer);
  }, [paused, reduceMotion, total, autoPlayMs]);

  if (total === 0) return null;

  // One slide needs no controls, no stacking and no autoplay — just the card.
  if (total === 1) {
    return <div className={cn("mx-auto w-full max-w-xl", className)}>{slides[0].content}</div>;
  }

  return (
    <div
      role="region"
      aria-roledescription="carousel"
      aria-label={label}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          previous();
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          next();
        }
      }}
      className={cn("relative", className)}
    >
      {/*
        `overflow-hidden` clips the neighbours at the section edge, and the
        vertical padding gives the centred slide's shadow somewhere to go.
      */}
      <div className="overflow-hidden px-1 py-3">
        <div className="relative mx-auto grid w-full max-w-xl [perspective:1400px] [&>*]:col-start-1 [&>*]:row-start-1">
          <AnimatePresence initial={false}>
            {slides.map((slide, index) => {
              const offset = ringOffset(index, active, total);
              const distance = Math.abs(offset);
              if (distance > VISIBLE_NEIGHBOURS) return null;

              const isActive = distance === 0;

              return (
                <motion.div
                  key={slide.id}
                  initial={false}
                  animate={{
                    x: `${offset * SIDE_SHIFT * 100}%`,
                    scale: isActive ? 1 : 0.88,
                    opacity: isActive ? 1 : 0.45,
                    rotateY: reduceMotion ? 0 : offset * -10,
                    zIndex: 10 - distance,
                    filter: isActive ? "blur(0px)" : "blur(1.5px)",
                  }}
                  transition={
                    reduceMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 260, damping: 32, mass: 0.9 }
                  }
                  /*
                    Everything off-centre is removed from the accessibility
                    tree and from pointer and keyboard reach. This is the
                    rule that makes overlapping live cards safe.
                  */
                  inert={!isActive}
                  aria-hidden={!isActive}
                  className={cn(
                    "w-full [transform-style:preserve-3d]",
                    !isActive && "pointer-events-none select-none",
                  )}
                >
                  {slide.content}
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      </div>

      {/* Controls: arrows flanking the dots, under the stack. */}
      <div className="mt-5 flex items-center justify-center gap-4">
        <button
          type="button"
          onClick={previous}
          aria-label={`Previous in ${label}`}
          className="inline-flex size-9 items-center justify-center rounded-full border border-line bg-surface text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-1.5">
          {slides.map((slide, index) => (
            <button
              key={slide.id}
              type="button"
              onClick={() => go(index)}
              aria-label={`Show ${slide.label}`}
              aria-current={index === active}
              className={cn(
                "h-1.5 rounded-full transition-all duration-300",
                index === active
                  ? "w-6 bg-brand"
                  : "w-1.5 bg-foreground/20 hover:bg-foreground/40",
              )}
            />
          ))}
        </div>

        <button
          type="button"
          onClick={next}
          aria-label={`Next in ${label}`}
          className="inline-flex size-9 items-center justify-center rounded-full border border-line bg-surface text-muted transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>

      {/*
        Spoken when the slide changes, so a screen reader following along
        is told where it now is. Visually hidden; the dots say the same
        thing to everybody else.
      */}
      <span aria-live="polite" className="sr-only">
        {`${slides[active].label}, ${active + 1} of ${total}`}
      </span>
    </div>
  );
}
