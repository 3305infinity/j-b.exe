import { CategoriesSection } from "@/components/landing/categories-section";
import { CrowdBand } from "@/components/landing/crowd-section";
import { LandingHighlights } from "@/components/landing/highlights";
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
            Real listings first, straight after the hero.

            Two sections used to come before this one: the argument about
            why opportunities get missed, with the source counts, and a
            second copy of the catalogue filtered to India. Both are gone.
            The hero already makes the argument, and a page that explains
            itself twice before showing anything is a page that does not
            trust what it has — so the first thing below the fold is now
            actual opportunities.

            Renders nothing when no shelf qualifies, so the page degrades
            to the explanatory sections rather than showing empty frames.
          */}
          <LandingHighlights />

          <CategoriesSection />
          <HowItWorksSection />
          <ProgressSection />
        </div>
      </main>

      <SiteFooter />

      {/*
        The crowd closes the page, below the footer rather than above it.

        It is scenery, not content: putting it between the last section
        and the footer meant the page ended on an illustration and then
        started again with links, which reads as two endings. Here the
        footer is the last thing anyone needs and the crowd walks on
        underneath it — the ground the whole page has been standing on.

        Outside `main` deliberately. It is `aria-hidden` scenery, so it
        belongs with the footer rather than inside the document's main
        content.
      */}
      <CrowdBand />
    </>
  );
}
