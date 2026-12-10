"use client";

import { ArrowRight, Bookmark, LineChart, Search, Send, Target } from "lucide-react";

import { SectionHeading } from "@/components/landing/section-heading";
import { useSearch } from "@/components/providers/search-provider";
import { Button } from "@/components/ui/button";

/**
 * The product's promise, not a progress report.
 *
 * This deliberately shows no percentages or completed checkmarks — a visitor
 * has no history, and inventing one would be dishonest. Real progress lives
 * on /dashboard and /insights, computed from the user's own board.
 */
const JOURNEY = [
  {
    icon: Search,
    title: "Find it",
    body: "One feed across jobs, internships, hackathons, competitions, scholarships and research.",
  },
  {
    icon: Bookmark,
    title: "Shortlist it",
    body: "Save anything worth a second look. Deadlines travel with it, so nothing quietly expires.",
  },
  {
    icon: Send,
    title: "Apply to it",
    body: "Your details stay in one place, so the fifth application costs a fraction of the first.",
  },
  {
    icon: LineChart,
    title: "Track it",
    body: "Six stages from interested to offer, with the numbers to show you're actually moving.",
  },
];

export function ProgressSection() {
  const { goToResults } = useSearch();

  return (
    <section
      id="progress"
      className="relative border-t border-line py-20 sm:py-24"
    >
      <div className="mx-auto max-w-[1180px] px-5">
        <div className="relative overflow-hidden rounded-3xl border border-line bg-surface p-8 sm:p-12">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-[-180px] size-[520px] -translate-x-1/2 animate-orb-spin rounded-full bg-[conic-gradient(from_0deg,var(--brand-sky),var(--brand-soft),var(--brand-violet),var(--brand-sky))] opacity-25 blur-[120px]"
          />

          <div className="relative">
            <SectionHeading
              eyebrow="The whole loop"
              icon={Target}
              align="center"
              title={
                <>
                  Rejection is loud.{" "}
                  <em className="text-gradient-brand italic">Progress is quiet.</em>
                </>
              }
              description="J*B Finder keeps a running record of the quiet part — so a slow week reads as a slow week, not as failure."
            />

            <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {JOURNEY.map((step, i) => {
                const Icon = step.icon;
                return (
                  <div
                    key={step.title}
                    style={{ animationDelay: `${i * 60}ms` }}
                    className="animate-pop rounded-xl border border-line bg-background/60 p-5"
                  >
                    <span className="grid size-10 place-items-center rounded-lg border border-line-strong bg-foreground/[0.04]">
                      <Icon className="size-[18px] text-brand-sky" />
                    </span>
                    <p className="mt-4 text-[15px] font-semibold text-foreground">
                      {step.title}
                    </p>
                    <p className="mt-2 text-[13.5px] leading-relaxed text-muted">
                      {step.body}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="mt-10 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
              <Button
                size="lg"
                className="group w-full sm:w-auto"
                onClick={() => goToResults({ query: "", kind: null })}
              >
                <span className="relative">Explore Opportunities</span>
                <ArrowRight className="relative transition-transform group-hover:translate-x-1" />
              </Button>

              <p className="text-[13px] text-muted-2">
                Free to browse · No account needed
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
