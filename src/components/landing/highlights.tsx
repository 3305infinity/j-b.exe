"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { HighlightSection, useHighlights } from "@/components/engagement/highlight-sections";

/**
 * The highlight shelves, on the landing page.
 *
 * ## Why they are here and not on Discover
 *
 * Shelves answer "what is worth looking at?", which is a question somebody
 * still has on the landing page and has already answered by the time they
 * open Discover. Putting them on Discover pushed the catalogue below a
 * screen of editorial picks, so the default response to "show me
 * opportunities" became "scroll". Here they are the point of the page.
 *
 * ## Every shelf, at full size
 *
 * This was briefly a trimmed two-shelf teaser, back when the catalogue was
 * also rendered further down this page. That listing section is gone, so
 * there is nothing left to tease — these are the real shelves, all of
 * them, and the link below goes to the full catalogue.
 *
 * The fetch happens here, once, and each shelf is rendered from the
 * result. Rendering `HighlightSections` instead would be tidier to read
 * and would request the endpoint a second time, because that component
 * does its own fetching.
 *
 * It renders nothing at all when no shelf qualifies, rather than showing
 * empty frames: an empty "Featured hackathons" block on a landing page
 * says the product has nothing in it. The cards are real and the counts
 * are real; nothing here is a mock.
 */
/**
 * The shelves this page carries, in order.
 *
 * Trending and Recently added are deliberately not here. They are weaker
 * claims — "somebody clicked this" and "this arrived" — and next to two
 * shelves that are about the opportunity's own merits they read as
 * filler. The server still builds them, and Discover still sorts by both,
 * so nothing is lost; they are just not what a landing page should lead
 * with.
 */
const SHELVES = ["featured-hackathons", "high-value-internships"];

export function LandingHighlights() {
  const { sections: all } = useHighlights();

  const sections = (all ?? [])
    .filter((s) => SHELVES.includes(s.id))
    .sort((a, b) => SHELVES.indexOf(a.id) - SHELVES.indexOf(b.id));

  if (sections.length === 0) return null;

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

      {sections.map((section) => (
        <HighlightSection key={section.id} section={section} carousel />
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
