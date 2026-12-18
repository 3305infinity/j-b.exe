"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Info } from "lucide-react";

import { EngagementStats } from "@/components/engagement/engagement-stats";
import { HighlightLabels } from "@/components/engagement/highlight-labels";
import { VoteButtons, type VoteState } from "@/components/engagement/vote-buttons";
import { JobCard } from "@/components/explore/job-card";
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

/** One card, with its labels and engagement controls attached. */
function HighlightJobCard({ card }: { card: HighlightCard }) {
  const initial: VoteState = {
    up: card.engagement.up,
    down: card.engagement.down,
    mine: card.engagement.myVote,
  };

  return (
    <div className="flex flex-col">
      {card.highlight.labels.length > 0 && (
        <HighlightLabels labels={card.highlight.labels} className="mb-2" />
      )}

      <JobCard job={card} />

      {/*
        Engagement sits below the card rather than inside it, so the card
        component stays exactly what it is everywhere else in the product.
      */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1">
        <EngagementStats engagement={card.engagement} />
        <VoteButtons opportunityId={card.id} initial={initial} />
      </div>
    </div>
  );
}

export function HighlightSection({
  section,
  compact = false,
}: {
  section: HighlightSectionData;
  compact?: boolean;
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
