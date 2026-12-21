"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Info } from "lucide-react";

import { EngagementStats } from "@/components/engagement/engagement-stats";
import { HighlightLabels } from "@/components/engagement/highlight-labels";
import { VoteButtons, type VoteState } from "@/components/engagement/vote-buttons";
import { JobCard } from "@/components/explore/job-card";
import { CoverflowCarousel } from "@/components/ui/coverflow-carousel";
import type { JobCard as JobCardData } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * The highlight shelves.
 *
 * ## Vertical sections, not carousels
 *
 * The brief rules out a wall of carousels, and it is right to: a horizontal
 * rail hides most of its contents behind a gesture, is awkward with a
 * keyboard, and on a phone competes with the page's own scroll. These are
 * ordinary responsive grids that a reader scrolls past — everything in a
 * shelf is visible at once, and the page stays one continuous column.
 *
 * ## Every shelf says why it exists
 *
 * Each carries its `because` line from the server. A shelf whose selection
 * rule you cannot see is indistinguishable from paid placement, and this
 * page has to remain a discovery tool rather than an advertisement.
 */

export interface HighlightCard extends JobCardData {
  highlight: { score: number; labels: string[] };
  engagement: {
    views: number;
    up: number;
    down: number;
    applyClicks: number;
    confirmedApplications: number;
    myVote: "UP" | "DOWN" | null;
  };
}

export interface HighlightSectionData {
  id: string;
  title: string;
  because: string;
  href: string;
  items: HighlightCard[];
}

/** Fetches the shelves once per mount. */
export function useHighlights(preview = false) {
  const [sections, setSections] = React.useState<HighlightSectionData[] | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const url = `/api/opportunities/highlights${preview ? "?preview=1" : ""}`;

    fetch(url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { sections?: HighlightSectionData[] }) => {
        if (!cancelled) setSections(data.sections ?? []);
      })
      .catch(() => {
        /*
         * The shelves are an enhancement. If they fail the reader still has
         * the catalogue, the filters and the search, so this renders
         * nothing rather than an error state that would imply the page is
         * broken when it is not.
         */
        if (!cancelled) {
          setSections([]);
          setFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [preview]);

  return { sections, failed };
}

/**
 * One card: labels, the listing, and its engagement controls.
 *
 * ## Why this is a single bordered shell
 *
 * The labels used to sit above the card and the engagement row below it,
 * both outside its border. On screen that read as three loose fragments
 * around a bordered box rather than one card, and in a carousel the
 * partially-visible slide showed floating label chips with no card under
 * them — which looks broken rather than clipped.
 *
 * So the shell owns the border and the background and the listing is
 * rendered without its own. The listing's full-card click overlay stays
 * inside its own `<article>`, so it still covers exactly the listing and
 * never swallows a vote button.
 *
 * `h-full` with `mt-auto` on the engagement row keeps every card in a row
 * the same height with its controls on a common baseline, however much or
 * little the listing itself has to say.
 */
function HighlightJobCard({
  card,
  trimProse = false,
}: {
  card: HighlightCard;
  /**
   * Passed straight through to the listing. This shell's own padding is
   * never touched: the card is meant to look the same everywhere, and
   * the only thing that changes is how much of a long sentence fits.
   */
  trimProse?: boolean;
}) {
  const initial: VoteState = {
    up: card.engagement.up,
    down: card.engagement.down,
    mine: card.engagement.myVote,
  };

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-sm transition-colors duration-200 hover:border-line-strong">
      {card.highlight.labels.length > 0 && (
        <HighlightLabels
          labels={card.highlight.labels}
          className="border-b border-line/70 px-4 py-2.5 sm:px-5"
        />
      )}

      {/*
        The one region allowed to overflow.

        Carousel slides are all given the same fixed height, tuned to the
        shorter shelf, so two shelves on a page match. A listing with more
        to say than that height therefore has to go somewhere, and the
        answer is not "get clipped": clipping the bottom of a job card
        removes its Apply button, which is the one thing the card exists
        for. So the listing scrolls and the labels above and the
        engagement row below stay pinned, which keeps every control
        reachable at any card height.

        `min-h-0` is what actually permits it — a flex child refuses to
        shrink past its content without it, and the region would push the
        card past its fixed height instead of scrolling.
      */}
      <div className="scrollbar-none flex min-h-0 flex-1 flex-col overflow-y-auto">
        <JobCard
          job={card}
          trimProse={trimProse}
          /*
            `my-auto` centres a listing that is shorter than the slide.
            Every slide is the same fixed height, so a compact hackathon
            card left ~200px of blank card under its buttons; centred,
            the leftover splits above and below and reads as margin
            rather than as something missing.

            `my-auto` rather than `items-center` on the parent: a centred
            flex item that outgrows a scroll container has its top cut
            off and cannot be scrolled back to, which is a real bug and
            not a cosmetic one. Auto margins degrade correctly — once the
            content is taller than the box the margins collapse to zero
            and it simply scrolls.
          */
          className="my-auto rounded-none border-0 bg-transparent hover:bg-transparent"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 px-4 py-3 sm:px-5">
        <EngagementStats engagement={card.engagement} />
        <VoteButtons opportunityId={card.id} initial={initial} />
      </div>
    </div>
  );
}

export function HighlightSection({
  section,
  compact = false,
  carousel = false,
}: {
  section: HighlightSectionData;
  compact?: boolean;
  /** Horizontal rail instead of a grid. */
  carousel?: boolean;
}) {
  const [showWhy, setShowWhy] = React.useState(false);

  return (
    <section className="mt-10 first:mt-0" aria-labelledby={`shelf-${section.id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex items-center gap-2">
          <h2
            id={`shelf-${section.id}`}
            className="text-[17px] font-semibold tracking-tight"
          >
            {section.title}
          </h2>
          <button
            type="button"
            onClick={() => setShowWhy((v) => !v)}
            aria-expanded={showWhy}
            aria-label={`Why these ${section.title.toLowerCase()}?`}
            className="rounded p-1 text-muted-2 transition-colors hover:text-foreground"
          >
            <Info className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <Link
          href={section.href}
          className="inline-flex items-center gap-1 text-[13px] text-muted transition-colors hover:text-foreground"
        >
          See all
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>

      {showWhy && (
        <p className="mt-2 max-w-3xl rounded-lg border border-line bg-foreground/[0.02] p-3 text-[12.5px] leading-relaxed text-muted">
          {section.because}
        </p>
      )}

      {carousel ? (
        <CoverflowCarousel
          className="mt-4"
          label={section.title}
          slides={section.items.map((card) => ({
            id: card.id,
            label: card.title,
            /*
              Only in the carousel. On a page the reader scrolls there is
              no cost to a listing that says more; here every slide gets
              one shared height, so a single wordy listing decides how
              tall twelve cards are.
            */
            content: <HighlightJobCard card={card} trimProse />,
          }))}
        />
      ) : (
        <div
          className={cn(
            "mt-4 grid gap-4",
            compact
              ? "sm:grid-cols-2 lg:grid-cols-3"
              : "lg:grid-cols-2 xl:grid-cols-3",
          )}
        >
          {section.items.map((card) => (
            <HighlightJobCard key={card.id} card={card} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Every shelf, in the order the server ranked them. */
export function HighlightSections({
  preview = false,
  compact = false,
  className,
}: {
  preview?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const { sections } = useHighlights(preview);

  // Nothing is rendered while loading: a skeleton for a block that may turn
  // out to be empty is a worse experience than the block simply appearing.
  if (!sections || sections.length === 0) return null;

  return (
    <div className={className}>
      {sections.map((section) => (
        <HighlightSection key={section.id} section={section} compact={compact} />
      ))}
    </div>
  );
}
