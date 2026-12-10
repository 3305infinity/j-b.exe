"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { ArrowRight, Info, Sparkles, UserPen } from "lucide-react";

import { OpportunityCard } from "@/components/ui/opportunity-card";
import { Button } from "@/components/ui/button";
import { CardSlider } from "@/components/ui/card-slider";
import { OpportunityCardSkeleton } from "@/components/ui/surface";
import { useAuth } from "@/hooks/use-auth";
import { fetcher, type SectionsResponse } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * The shelves above the search results.
 *
 * Every shelf states the rule that built it. A list of jobs whose selection
 * criteria you cannot see is indistinguishable from an ad, and the whole
 * point of these is that they are not — "Closing soon" means the employer
 * stated a deadline inside two weeks, and it says so.
 *
 * Empty shelves never render. The API drops them, because a "Remote roles"
 * heading above nothing implies the catalog is empty of remote work rather
 * than that this particular slice came back short.
 */

function Shelf({
  title,
  because,
  jobs,
  href,
  total,
  reasons,
}: {
  title: string;
  because: string;
  jobs: SectionsResponse["sections"][number]["items"];
  href: string;
  total: number;
  reasons?: Record<string, string[]>;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold text-foreground">{title}</h2>
          {/* The rule, not a tagline. */}
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted-2">
            {because}
          </p>
        </div>

        {total > jobs.length && (
          <Link
            href={href}
            className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-muted transition-colors hover:text-foreground"
          >
            See all {total}
            <ArrowRight className="size-3.5" />
          </Link>
        )}
      </div>

      <CardSlider label={title}>
        {jobs.map((job) => (
          <div key={job.id} className="flex h-full w-full flex-col gap-2">
            <OpportunityCard job={job} className="flex-1" />

            {/* Why this specific job is here. Facts only. */}
            {reasons?.[job.id] && reasons[job.id].length > 0 && (
              <ul className="space-y-1 rounded-xl border border-brand/25 bg-brand/[0.06] px-3 py-2">
                {reasons[job.id].slice(0, 3).map((reason) => (
                  <li
                    key={reason}
                    className="flex gap-1.5 text-[11.5px] leading-relaxed text-muted"
                  >
                    <Sparkles className="mt-0.5 size-3 shrink-0 text-brand-sky" />
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </CardSlider>
    </section>
  );
}

export function ExploreSections({ className }: { className?: string }) {
  const { isSignedIn, isLoading: authLoading } = useAuth();

  // Keyed on sign-in state so the shelves re-fetch after login rather than
  // leaving a signed-in user looking at the anonymous set.
  const { data, isLoading } = useSWR<SectionsResponse>(
    `/api/opportunities/sections?signedIn=${isSignedIn}`,
    () => fetcher<SectionsResponse>("/api/opportunities/sections"),
    { revalidateOnFocus: false },
  );

  if (authLoading || (isLoading && !data)) {
    return (
      <div className={cn("space-y-3", className)}>
        <div className="h-5 w-48 animate-pulse rounded bg-foreground/[0.06]" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <OpportunityCardSkeleton key={i} />
          ))}
        </div>
      </div>
    );
  }

  if (!data) return null;

  const hasShelves = data.sections.length > 0;
  const hasEmpties = (data.emptyCategories?.length ?? 0) > 0;
  if (!hasShelves && !hasEmpties && !data.recommendationPrompt) return null;

  return (
    <div className={cn("space-y-8", className)}>
      {/* Shown instead of a recommended shelf when there is nothing to match on. */}
      {data.recommendationPrompt && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-surface/50 p-4">
          <UserPen className="size-4 shrink-0 text-muted-2" />
          <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted">
            {data.recommendationPrompt}
          </p>
          <Button size="sm" variant="secondary" asChild>
            <Link href={data.signedIn ? "/profile" : "/signup"}>
              {data.signedIn ? "Update profile" : "Create an account"}
            </Link>
          </Button>
        </div>
      )}

      {!data.signedIn && hasShelves && (
        <p className="flex items-start gap-2 text-[12.5px] leading-relaxed text-muted-2">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          Sign in and we can rank these against your batch, branch and skills
          instead of showing everyone the same shelves.
        </p>
      )}

      {data.sections.map((section) => (
        <Shelf
          key={section.id}
          title={section.title}
          because={section.because}
          jobs={section.items}
          href={section.href}
          total={section.total}
          reasons={section.reasons}
        />
      ))}

      {/*
        The categories that came back empty, named.

        Without this the page is ambiguous in exactly the wrong direction: a
        missing "Scholarships" shelf looks like an editorial choice, when it
        actually means no connector supplies scholarships yet. Saying so is
        the difference between a gap and a gap we are hiding.
      */}
      {data.emptyCategories && data.emptyCategories.length > 0 && (
        <p className="flex items-start gap-2 border-t border-line pt-5 text-[12.5px] leading-relaxed text-muted-2">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Nothing in the catalog yet for{" "}
            <span className="text-muted">
              {data.emptyCategories.map((c) => c.title).join(", ")}
            </span>
            . These categories are queried on every load — they are empty
            because no connected source currently publishes them, not because
            they are filtered out.{" "}
            <Link
              href="/sources"
              className="text-muted underline underline-offset-4 transition-colors hover:text-foreground"
            >
              See every source and what is blocking the rest
            </Link>
            .
          </span>
        </p>
      )}
    </div>
  );
}
