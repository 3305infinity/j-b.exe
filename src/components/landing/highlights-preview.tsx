"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { HighlightSection, useHighlights } from "@/components/engagement/highlight-sections";

/**
 * A taste of the live catalogue, on the marketing page.
 *
 * ## Why a preview rather than the full set
 *
 * This page's job is to explain what the product is and send people into
 * it. Reproducing Explore here would mean two places to maintain and a
 * landing page that is slower than the thing it is advertising, so each
 * shelf is trimmed to three cards server-side (`?preview=1`) and the two
 * strongest shelves are shown. Everything else is one click away.
 *
 * It renders nothing at all when the catalogue has no qualifying listings,
 * rather than showing empty frames — an empty "Featured hackathons" block
 * on a marketing page says the product has nothing in it.
 *
 * The cards are the real ones, with real counts. Nothing here is a mock.
 */

/** The shelves worth showing to somebody who has not signed in. */
const PREVIEW_SHELVES = ["featured-hackathons", "high-value-internships"];

export function HighlightsPreview() {
  const { sections } = useHighlights(true);

  const shown = (sections ?? []).filter((s) => PREVIEW_SHELVES.includes(s.id));
  if (shown.length === 0) return null;

  return (
    <section className="mx-auto w-full max-w-6xl px-5 py-16 sm:py-20">
      <div className="mb-8 max-w-2xl">
        <h2 className="text-balance text-2xl font-semibold tracking-tight sm:text-3xl">
          Open right now
        </h2>
        <p className="mt-2 text-[14.5px] leading-relaxed text-muted">
          Live from the catalogue, ranked on evidence the listing itself
          states — not on who paid. Every shelf will tell you how it was
          built.
        </p>
      </div>

      {shown.map((section) => (
        <HighlightSection key={section.id} section={section} compact />
      ))}

      <div className="mt-10">
        <Link
          href="/explore"
          className="inline-flex items-center gap-1.5 rounded-lg border border-line px-4 py-2.5 text-[14px] font-medium transition-colors hover:bg-foreground/[0.04]"
        >
          Browse everything
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
