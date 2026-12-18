import { CategoriesSection } from "@/components/landing/categories-section";
import { CrowdBand, CrowdSection } from "@/components/landing/crowd-section";
import { ExploreSection } from "@/components/landing/explore-section";
import { HighlightsPreview } from "@/components/landing/highlights-preview";
import { HowItWorksSection } from "@/components/landing/how-it-works-section";
import { ProgressSection } from "@/components/landing/progress-section";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteHeader } from "@/components/landing/site-header";
import { HeroSection } from "@/components/ui/hero-section";

export default function LandingPage() {
  return (
    <>
      <SiteHeader />

      <main id="top" className="flex-1">
        <HeroSection />

        {/*
          Everything below the hero, on the hero's background.

          The hero paints a blurred conic orb and a 64px grid behind
          itself; no other section had either, so the page went from a
          tinted, textured band to flat white at the first section break —
          which is what the screenshots showed.

          The texture is a sibling layer rather than something applied to
          `main`, because the hero draws its own copy of the grid and two
          grids over the same pixels is darker than one. This starts where
          the hero's stops. Its top mask fades in over 260px, meeting the
          hero's own `mask-fade-b` as that fades out, so the handoff has no
          visible seam. A second orb, half the hero's strength, sits low in
          the page so the colour does not simply run out.

          `isolate` keeps the negative z-indexes inside this subtree;
          everything here is inert and hidden from assistive tech.
        */}
        <div className="relative isolate">
          <div
            aria-hidden="true"
            // Held well below the hero's strength. The hero shows its grid
            // for one screen and then masks it away; this one runs for the
            // whole page, and at full strength that stops reading as
            // texture and starts reading as a pattern of squares.
            className="bg-grid mask-fade-t pointer-events-none absolute inset-0 -z-10 opacity-40"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-[14%] left-1/2 -z-10 h-[620px] w-[min(1100px,130vw)] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,var(--brand-soft),transparent)] opacity-[calc(var(--glow-opacity)*0.45)] blur-[150px]"
          />

          {/*
            The argument goes first, straight after the hero: state the
            problem before the page starts showing solutions.
          */}
          <CrowdSection />

          {/*
            Real listings, early. The argument above states the problem;
            this is the first evidence the product solves it, and it comes
            before the explanatory sections rather than after them.

            Renders nothing when the catalogue has no qualifying listings,
            so the page degrades to what it was rather than showing an
            empty frame.
          */}
          <HighlightsPreview />

          <ExploreSection />
          <CategoriesSection />
          <HowItWorksSection />
          <ProgressSection />
          {/*
            The crowd is the last thing on the page, running the full width
            into the footer — the ground everything above has been standing
            on, rather than a block of people walking through the middle of
            it.
          */}
          <CrowdBand />
        </div>
      </main>

      <SiteFooter />
    </>
  );
}
