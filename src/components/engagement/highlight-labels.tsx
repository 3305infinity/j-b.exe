"use client";

import { cn } from "@/lib/utils";

/**
 * The labels a listing earned, and only those.
 *
 * ## Restraint is the design
 *
 * The brief asks for clear labels and, two lines later, for no excessive
 * badges. Those are the same requirement seen from both sides: a label is
 * only informative while labels are scarce. Six badges on a card is
 * decoration, and a reader stops reading any of them.
 *
 * So:
 *   - At most two are rendered per card, in a fixed priority order, and the
 *     rest are dropped rather than wrapped onto a second line.
 *   - Only one carries colour — the strongest one — so the eye has somewhere
 *     to land. The second is quiet.
 *   - A label appears only when the scorer recorded evidence for it, and an
 *     administrator can suppress any label that turns out to mislead.
 *
 * `featured` is not rendered here. Being featured is already said by the
 * section the card sits in, and repeating it on the card is the kind of
 * redundancy that turns a discovery page into an advertisement.
 */

const LABELS: Record<
  string,
  { text: string; title: string; tone: "strong" | "quiet" }
> = {
  "high-prize-pool": {
    text: "High prize pool",
    title: "This listing states a prize large enough to qualify in its own currency.",
    tone: "strong",
  },
  "recognized-organizer": {
    text: "Recognized organizer",
    title:
      "Several independent sources carry this organisation, or a human-maintained list includes it.",
    tone: "strong",
  },
  "top-internship": {
    text: "Top internship",
    title:
      "Scored highly on employer corroboration, stated compensation, clear eligibility and a checked link.",
    tone: "strong",
  },
  trending: {
    text: "Trending",
    title: "Attracting views, votes and applications right now, relative to its age.",
    tone: "strong",
  },
  "closing-soon": {
    text: "Closing soon",
    title: "Its stated deadline is within a week.",
    tone: "quiet",
  },
  "stated-stipend": {
    text: "Stipend stated",
    title: "The employer stated what this pays, rather than leaving it undisclosed.",
    tone: "quiet",
  },
  "recently-added": {
    text: "Recently added",
    title: "Entered the catalogue in the last seven days.",
    tone: "quiet",
  },
};

/** Strongest claim first. Anything past the second is not rendered. */
const PRIORITY = [
  "high-prize-pool",
  "top-internship",
  "recognized-organizer",
  "trending",
  "closing-soon",
  "stated-stipend",
  "recently-added",
];

export function HighlightLabels({
  labels,
  max = 2,
  className,
}: {
  labels: string[];
  max?: number;
  className?: string;
}) {
  const shown = PRIORITY.filter((id) => labels.includes(id)).slice(0, max);
  if (shown.length === 0) return null;

  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {shown.map((id, index) => {
        const label = LABELS[id];
        // Only the first keeps its colour, whatever its own tone.
        const strong = index === 0 && label.tone === "strong";
        return (
          <span
            key={id}
            title={label.title}
            className={cn(
              "rounded-md px-1.5 py-0.5 text-[11px] font-medium",
              strong
                ? "bg-brand/10 text-brand ring-1 ring-brand/25"
                : "bg-foreground/[0.05] text-muted-2 ring-1 ring-line",
            )}
          >
            {label.text}
          </span>
        );
      })}
    </div>
  );
}
