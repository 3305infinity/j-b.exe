"use client";

import useSWR from "swr";
import { ArrowUpRight, LayoutGrid, Sparkles } from "lucide-react";

import { SectionHeading } from "@/components/landing/section-heading";
import { useSearch } from "@/components/providers/search-provider";
import { CardSlider } from "@/components/ui/card-slider";
import { fetcher, type StatsResponse } from "@/lib/api";
import { toDbEnum } from "@/lib/enums";
import { TYPES } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

export function CategoriesSection() {
  const { goToResults } = useSearch();

  // Real counts from the catalog. While they are loading, or if the request
  // fails, the count simply does not render — a made-up number next to a
  // category would be the most quietly misleading thing on the page.
  const { data } = useSWR<StatsResponse>("/api/stats", fetcher, {
    revalidateOnFocus: false,
  });
  const counts = data?.catalog.byType ?? {};

  return (
    <section
      id="categories"
      className="relative border-t border-line py-20 sm:py-24"
    >
      <div className="mx-auto max-w-[1180px] px-5">
        <SectionHeading
          eyebrow="Categories"
          icon={LayoutGrid}
          align="center"
          title="Every kind of opportunity, one place"
          description="Career growth isn't only job boards. J*B Finder tracks the contests, grants and programs that actually move a student's résumé forward."
        />

        <CardSlider label="Opportunity categories" className="mt-8">
          {TYPES.map((category) => {
            const Icon = category.icon;
            const count = counts[toDbEnum(category.type)] ?? 0;

            return (
              <button
                key={category.type}
                type="button"
                onClick={() => goToResults({ kind: category.type, query: "" })}
                className="group relative flex h-full w-full flex-col items-start gap-3 overflow-hidden rounded-2xl border border-line bg-surface p-6 text-left transition-[transform,border-color,box-shadow] duration-300 hover:-translate-y-1 hover:border-line-strong hover:shadow-[0_24px_60px_-30px_var(--brand)]"
              >
                {/* Hover wash */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-br from-brand/[0.12] to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100"
                />

                <span className="relative grid size-11 place-items-center rounded-xl border border-line-strong bg-foreground/[0.04]">
                  <Icon className={cn("size-5", category.accent)} />
                </span>

                <span className="relative flex w-full items-center justify-between gap-2">
                  <span className="text-[16px] font-semibold text-foreground">
                    {category.label}
                  </span>
                  <ArrowUpRight className="size-4 shrink-0 text-muted-2 transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-foreground" />
                </span>

                <span className="relative text-[13.5px] leading-relaxed text-muted">
                  {category.description}
                </span>

                {count > 0 && (
                  <span className="relative mt-auto pt-2 text-[12.5px] font-medium text-muted-2">
                    {count} {count === 1 ? "listing" : "listings"}
                  </span>
                )}
              </button>
            );
          })}

          {/* Trailing slide */}
          <div className="relative flex h-full w-full flex-col items-start gap-3 rounded-2xl border border-dashed border-line-strong bg-surface/40 p-6">
            <span className="grid size-11 place-items-center rounded-xl border border-dashed border-line-strong bg-foreground/[0.02]">
              <Sparkles className="size-5 text-muted-2" />
            </span>

            <p className="text-[16px] font-semibold text-foreground">
              More sources coming
            </p>

            <p className="text-[13.5px] leading-relaxed text-muted">
              Conferences, open-source bounties and alumni referrals are next on
              the roadmap.
            </p>

            <span className="mt-auto pt-2 text-[12.5px] font-medium text-muted-2">
              In progress
            </span>
          </div>
        </CardSlider>
      </div>
    </section>
  );
}
