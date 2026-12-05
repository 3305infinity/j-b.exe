import { CategoriesSection } from "@/components/landing/categories-section";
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
        <ExploreSection />
        <CategoriesSection />
        <HowItWorksSection />
        <ProgressSection />
      </main>

      <SiteFooter />
    </>
  );
}
