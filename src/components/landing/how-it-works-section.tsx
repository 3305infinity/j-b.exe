"use client";

import * as React from "react";
import {
  Bookmark,
  LineChart,
  Route,
  Search,
  Send,
  type LucideIcon,
} from "lucide-react";

import { SectionHeading } from "@/components/landing/section-heading";
import { cn } from "@/lib/utils";

interface Step {
  id: string;
  label: string;
  icon: LucideIcon;
  title: string;
  body: string;
  detail: string[];
}

const STEPS: Step[] = [
  {
    id: "discover",
    label: "Discover",
    icon: Search,
    title: "Find what you'd never have searched for",
    body: "One feed for jobs, internships, hackathons, contests, scholarships and research — filtered to your skills and stage, not to whoever paid for placement.",
    detail: [
      "Search by role, company, skill or opportunity type",
      "Filter by remote, hybrid or on-site",
      "Surface deadlines before they quietly pass",
    ],
  },
  {
    id: "save",
    label: "Save",
    icon: Bookmark,
    title: "Keep a shortlist that doesn't live in 14 browser tabs",
    body: "Bookmark anything interesting in one tap. Your shortlist carries deadlines with it, so nothing sits forgotten until the day after it closed.",
    detail: [
      "One-tap save from any card",
      "Deadline countdowns on every saved item",
      "Group by category or urgency",
    ],
  },
  {
    id: "apply",
    label: "Apply",
    icon: Send,
    title: "Apply without rebuilding your details every time",
    body: "Your profile, résumé and standard answers stay in one place, so the fifth application takes a fraction of the time the first one did.",
    detail: [
      "Reusable profile and résumé versions",
      "Per-application notes and checklists",
      "Mark applied and move on",
    ],
  },
  {
    id: "track",
    label: "Track",
    icon: LineChart,
    title: "See the whole pipeline, not just the last rejection",
    body: "A personal board moves each application from saved to applied to interview to offer — with the momentum stats to prove you're actually making progress.",
    detail: [
      "Kanban board across four stages",
      "Streaks, quests and weekly Wrapped",
      "Response-rate and activity insights",
    ],
  },
];

export function HowItWorksSection() {
  const [active, setActive] = React.useState(0);
  const step = STEPS[active];
  const StepIcon = step.icon;

  return (
    <section
      id="how-it-works"
      className="relative border-t border-line py-20 sm:py-24"
    >
      <div className="mx-auto max-w-[1180px] px-5">
        <SectionHeading
          eyebrow="How it works"
          icon={Route}
          align="center"
          title={
            <>
              Discover <Arrow /> Save <Arrow /> Apply <Arrow /> Track
            </>
          }
          description="Four steps, one loop. Pick a step to see what it does."
        />

        <div className="mt-12 grid gap-8 lg:grid-cols-[320px_1fr] lg:gap-12">
          {/* Step selector */}
          <ol className="relative flex gap-3 overflow-x-auto pb-2 lg:flex-col lg:overflow-visible lg:pb-0 scrollbar-none">
            {STEPS.map((s, i) => {
              const Icon = s.icon;
              const isActive = i === active;

              return (
                <li key={s.id} className="shrink-0 lg:shrink lg:w-full">
                  <button
                    type="button"
                    onClick={() => setActive(i)}
                    aria-current={isActive ? "step" : undefined}
                    className={cn(
                      "flex w-full items-center gap-3.5 rounded-xl border p-3.5 text-left transition-[border-color,background-color]",
                      isActive
                        ? "border-brand/50 bg-brand/[0.12]"
                        : "border-line bg-surface hover:border-line-strong",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-9 shrink-0 place-items-center rounded-lg border transition-colors",
                        isActive
                          ? "border-transparent bg-gradient-to-br from-brand-sky to-brand-violet text-white"
                          : "border-line-strong bg-foreground/[0.04] text-muted",
                      )}
                    >
                      <Icon className="size-[18px]" />
                    </span>

                    <span className="min-w-0">
                      <span className="block text-[11px] font-medium uppercase tracking-[0.14em] text-muted-2">
                        Step {i + 1}
                      </span>
                      <span
                        className={cn(
                          "block text-[15px] font-semibold",
                          isActive ? "text-foreground" : "text-muted",
                        )}
                      >
                        {s.label}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>

          {/* Detail panel */}
          <div
            key={step.id}
            // The 90px purple blur that used to sit in the corner of this
            // panel is gone. It lit nothing and said nothing; it was there
            // because panels in generated designs always have one.
            className="animate-pop relative rounded-xl border border-line bg-surface p-7 sm:p-9"
          >
            <div className="relative">
              {/* Same pill as the hero and the section headings. */}
              <span className="inline-flex items-center gap-2 rounded-full border border-line-strong bg-foreground/[0.04] px-3.5 py-1.5 text-[13px] text-muted">
                <StepIcon className="size-3.5 text-brand-sky" />
                {step.label}
              </span>

              <h3 className="mt-5 max-w-[560px] font-display text-[28px] font-normal leading-[1.1] tracking-[-0.015em] text-foreground sm:text-[34px]">
                {step.title}
              </h3>

              <p className="mt-3.5 max-w-[540px] text-[15.5px] leading-relaxed text-muted">
                {step.body}
              </p>

              <ul className="mt-7 grid gap-3 sm:grid-cols-2">
                {step.detail.map((d) => (
                  <li
                    key={d}
                    className="flex items-start gap-2.5 rounded-xl border border-line bg-foreground/[0.02] p-3.5 text-[13.5px] leading-snug text-muted"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-1.5 size-1.5 shrink-0 rounded-full bg-brand"
                    />
                    {d}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Arrow() {
  return (
    <span aria-hidden="true" className="mx-1.5 text-muted-2">
      →
    </span>
  );
}
