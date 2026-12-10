import { CategoriesSection } from "@/components/landing/categories-section";
import { CrowdBand, CrowdSection } from "@/components/landing/crowd-section";
import { ExploreSection } from "@/components/landing/explore-section";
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
          The argument goes second, straight after the hero: state the
          problem before the page starts showing solutions.
        */}
        <CrowdSection />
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
      </main>

      <SiteFooter />
    </>
  );
}
