"use client";

import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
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

/**
 * The height every slide is given, in every carousel on the page.
 *
 * ## Why it is fixed rather than measured
 *
 * Left to itself each carousel takes the height of its own tallest card,
 * so two shelves side by side end up different heights — hackathon cards
 * carry prize and deadline rows that internship cards do not. Sizing both
 * from one constant is the only way they match, and it is deliberately
 * tuned to the *shorter* shelf: a height set by the tallest card leaves a
 * band of empty card under every other one.
 *
 * One number rather than a responsive pair. There used to be two, on
 * the reasoning that a narrower card wraps more and so must be taller.
 * Measured, the phone came out *shorter* than the desktop — 439 against
 * 449 — because the shelf that is tallest is not the same shelf at both
 * widths. Breakpoints here should be measured, never reasoned about.
 *
 * ## Where the number came from
 *
 * Measured, after three wrong guesses — one of which shipped with the
 * Apply button half-cut, which is what guessing at this costs.
 *
 * Rendered at its natural height the tallest live card — a Skydio
 * internship with a compensation sentence running to three lines, a
 * paragraph of eligibility and a skills row — came to 465px including
 * the label header and the engagement footer, against about 290px for
 * everything else in either shelf. One listing was setting the height
 * of twelve cards.
 *
 * So the fix was to make that card say less, not to make every card
 * smaller. Squeezing the card's own geometry — padding, gaps, the org
 * mark — was tried and reverted: it changes how twelve cards look to
 * fix what one card says, and the slide is supposed to be the same card
 * the reader meets on Explore. `JobCard`'s `trimProse` caps the rows an
 * employer can write a paragraph into instead.
 *
 * The rest came from the header: a long title used to push the save
 * button onto a row of its own, because `flex-wrap` decides to wrap
 * from content size and no amount of `min-w-0` talks it out of that.
 * Un-wrapping that row cost nothing and took the tallest slide to 449.
 *
 * Below this is diminishing: at 576px a job card with a two-line title
 * and a full meta block is about 450px whatever you do to its prose,
 * because what is left are facts. Going materially shorter means
 * letting the two or three wordiest cards scroll.
 *
 * Re-measure, do not re-guess: set `SLIDE_HEIGHT` to a string with no
 * height class in it, load the page, and the grid row sizes itself to
 * the tallest slide in the shelf, which is the number this constant has
 * to clear. Measure every width you ship. And re-measure after any
 * change to the slide's *width* — the 423px once recorded here was
 * taken against a column that had silently grown to 800px, which made
 * every height below it wrong.
 *
 * ## What happens to a card that still does not fit
 *
 * Its middle scrolls — see `HighlightJobCard`, where the listing sits in
 * the one region allowed to overflow while the labels and the engagement
 * row stay pinned. That keeps an outlier reachable, but it is the
 * fallback, not the plan: a card whose Apply button needs scrolling to
 * reach looks broken, so the height is set to fit rather than to clip.
 */
const SLIDE_HEIGHT = "h-[460px]";

/**
 * How far a neighbour sits from the centre, as a fraction of slide width.
 *
 * Wide enough that a neighbour clears the centred card instead of sliding
 * under its edge. At 0.56 the two overlapped by nearly half, and the
 * neighbour's text showed through beside the active card's own — which
 * read as one broken card rather than three stacked ones.
 */
const SIDE_SHIFT = 0.74;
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

  // One slide needs no controls, no stacking and no autoplay — just the
  // card, at the same height as every other shelf on the page.
  if (total === 1) {
    return (
      <div className={cn("mx-auto w-full max-w-xl", SLIDE_HEIGHT, className)}>
        {slides[0].content}
      </div>
    );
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
        {/*
          `grid-template-rows: minmax(0, 1fr)` is doing real work here, not
          decoration. A grid's implicit row is `auto`, which means it sizes
          to its tallest item — so a fixed height on this container was
          simply overflowed by a tall card, the row grew to ~650px, and
          `h-full` on the card resolved to that grown height instead of the
          448 asked for. The scroll region inside then had nothing to
          scroll against and every card was a different height again.

          Declaring the row as `minmax(0, 1fr)` makes it exactly the
          container's height and no more; `minmax(0, …)` rather than plain
          `1fr` because `1fr` has an automatic minimum of min-content,
          which is the same overflow by another name.

          The column needs the identical treatment, and for the identical
          reason — the implicit column is `auto`, so it sizes to the
          widest item's content and ignores `max-w-xl` on this element.
          One card put a long compensation sentence on a `whitespace-
          nowrap` line, which made its min-content width about 800px; the
          column grew to that, `w-full` on the slide resolved to the
          grown column, and the internships shelf rendered visibly wider
          than the hackathons shelf beside it. The line did not truncate
          either, because nothing was ever narrower than it.
        */}
        <div
          className={cn(
            "relative mx-auto grid w-full max-w-xl [grid-template-columns:minmax(0,1fr)] [grid-template-rows:minmax(0,1fr)] [perspective:1400px] [&>*]:col-start-1 [&>*]:row-start-1 [&>*]:min-h-0 [&>*]:min-w-0",
            SLIDE_HEIGHT,
          )}
        >
            {slides.map((slide, index) => {
              const offset = ringOffset(index, active, total);
              const distance = Math.abs(offset);
              const isActive = distance === 0;
              const hidden = distance > VISIBLE_NEIGHBOURS;

              /*
               * Every slide stays mounted, including the ones nobody can
               * see. The slides share one grid cell, so the cell — and
               * therefore the carousel — is as tall as the tallest
               * mounted slide. Unmounting the distant ones made that
               * "the tallest of the three currently on screen", which is
               * a different number for every position: the cards visibly
               * changed size as you paged through them. Keeping them all
               * mounted makes the height the tallest card in the shelf,
               * once, and every card is stretched to it.
               *
               * The cost is the whole shelf in the DOM rather than three
               * of it. That is six cards, which is what the grid layout
               * rendered anyway, and the hidden ones are inert.
               */
              const slot = hidden ? Math.sign(offset) : offset;

              return (
                <motion.div
                  key={slide.id}
                  initial={false}
                  animate={{
                    x: `${slot * SIDE_SHIFT * 100}%`,
                    scale: isActive ? 1 : 0.82,
                    // Faint enough to read as background. At 0.45 the
                    // neighbours competed with the card being read.
                    opacity: hidden ? 0 : isActive ? 1 : 0.3,
                    rotateY: reduceMotion ? 0 : slot * -10,
                    zIndex: hidden ? 0 : 10 - distance,
                    filter: isActive ? "blur(0px)" : "blur(2px)",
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
                    // `h-full` as well as grid stretch: the slide must be
                    // exactly the row's height for the card inside it to
                    // have a bound to scroll against.
                    "h-full min-h-0 w-full rounded-xl [transform-style:preserve-3d]",
                    // Lifts the centred card off the two behind it, so the
                    // stack reads as depth rather than as overlap.
                    isActive && "shadow-[0_28px_70px_-28px_rgba(15,12,40,0.45)]",
                    !isActive && "pointer-events-none select-none",
                  )}
                >
                  {slide.content}
                </motion.div>
              );
            })}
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
