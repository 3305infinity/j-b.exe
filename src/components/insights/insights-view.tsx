"use client";

import * as React from "react";
import Link from "next/link";
import { Award, Percent, Send, Target, TrendingUp } from "lucide-react";

import { Button } from "@/components/ui/button";

import {
  Card,
  CardTitle,
  EmptyState,
  PageHeader,
  StatTile,
} from "@/components/ui/surface";
import { useApplications } from "@/hooks/use-applications";
import { useSaved } from "@/hooks/use-saved";
import { toTypeKey } from "@/lib/enums";
import { STAGES, TYPE_META } from "@/lib/taxonomy";
import { cn, pluralize } from "@/lib/utils";

/* -------------------------------------------------------------------------- */
/*  Funnel — one measure across ordered stages, so one hue. The stage dot      */
/*  carries identity, bar length carries magnitude.                            */
/* -------------------------------------------------------------------------- */

function StageFunnel() {
  const { applications, countByStage } = useApplications();
  const total = applications.length;

  if (total === 0) {
    return (
      <Card>
        <CardTitle icon={Target}>Pipeline</CardTitle>
        <p className="mt-4 rounded-xl border border-dashed border-line px-3 py-8 text-center text-[13px] text-muted-2">
          Track an application and your funnel appears here.
        </p>
      </Card>
    );
  }

  return (
    <Card>
      <CardTitle icon={Target}>Pipeline by stage</CardTitle>

      <div className="mt-4 space-y-2.5">
        {STAGES.map((stage) => {
          const n = countByStage(stage.stage);
          const pct = total ? (n / total) * 100 : 0;

          return (
            <div key={stage.stage}>
              <div className="flex items-center justify-between gap-3 text-[12.5px]">
                <span className="flex items-center gap-2 text-muted">
                  <span className={cn("size-2 rounded-full", stage.dot)} />
                  {stage.label}
                </span>
                <span className="text-foreground">
                  <span className="font-semibold">{n}</span>
                  <span className="ml-1.5 text-muted-2">
                    {Math.round(pct)}%
                  </span>
                </span>
              </div>

              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-foreground/[0.06]">
                <div
                  className="h-full rounded-full bg-chart-1 transition-[width] duration-500"
                  style={{ width: `${Math.max(pct, n > 0 ? 3 : 0)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-4 text-[11.5px] text-muted-2">
        Live from your board — {total} tracked{" "}
        {pluralize(total, "application")}.
      </p>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/*  Category breakdown — magnitude by category. One series, one hue, sorted    */
/*  descending with direct value labels, so no legend is needed.               */
/* -------------------------------------------------------------------------- */

function CategoryBreakdown() {
  const { applications } = useApplications();

  // The job travels with each tracked application, so this needs no lookup.
  const counts = new Map<string, number>();
  for (const a of applications) {
    counts.set(a.job.type, (counts.get(a.job.type) ?? 0) + 1);
  }

  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...rows.map(([, n]) => n));

  return (
    <Card>
      <CardTitle icon={TrendingUp}>Where you&apos;re applying</CardTitle>

      {rows.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-line px-3 py-8 text-center text-[13px] text-muted-2">
          No tracked applications yet.
        </p>
      ) : (
        <div className="mt-4 space-y-3">
          {rows.map(([type, n]) => {
            const meta = TYPE_META[toTypeKey(type)];
            const Icon = meta?.icon;

            return (
              <div key={type} className="flex items-center gap-3">
                <span className="flex w-[108px] shrink-0 items-center gap-1.5 text-[12.5px] text-muted">
                  {Icon && <Icon className="size-3.5 shrink-0 text-muted-2" />}
                  <span className="truncate">{meta?.label ?? type}</span>
                </span>

                <div className="h-5 min-w-0 flex-1 overflow-hidden rounded bg-foreground/[0.04]">
                  <div
                    className="h-full rounded bg-chart-1 transition-[width] duration-500"
                    style={{ width: `${(n / max) * 100}%` }}
                  />
                </div>

                <span className="w-5 shrink-0 text-right text-[12.5px] font-semibold text-foreground">
                  {n}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <p className="mt-4 text-[11.5px] text-muted-2">
        Live from your board.
      </p>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */

export function InsightsView() {
  const { applications, countByStage } = useApplications();
  const { count: savedCount } = useSaved();

  const sent = applications.filter((a) => a.stage !== "interested").length;

  const advanced =
    countByStage("assessment") + countByStage("interview") + countByStage("offer");

  /**
   * Null until something has actually been submitted.
   *
   * A rate with no denominator is not a rate, and rendering "0%" to someone
   * who has not applied to anything reads as rejection rather than as an
   * absence of data.
   */
  const responseRate = sent > 0 ? Math.round((advanced / sent) * 100) : null;
  const offers = countByStage("offer");

  return (
    <div className="space-y-6">
      <PageHeader
        icon={TrendingUp}
        title="Insights"
        description="Rejection is loud and progress is quiet. This is the quiet part, counted."
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Applications sent"
          value={sent}
          icon={Send}
          delta={`${applications.length} tracked in total`}
        />
        <StatTile
          label="Response rate"
          value={responseRate === null ? "—" : `${responseRate}%`}
          icon={Percent}
          delta={
            responseRate === null
              ? "nothing submitted yet"
              : `${advanced} of ${sent} reached assessment or beyond`
          }
          tone={responseRate !== null && responseRate >= 30 ? "positive" : "neutral"}
        />
        <StatTile
          label="Offers"
          value={offers}
          icon={Award}
          delta={offers > 0 ? "nice." : "not yet — keep going"}
          tone={offers > 0 ? "positive" : "neutral"}
        />
        <StatTile
          label="Saved"
          value={savedCount}
          icon={Target}
          delta="on your shortlist"
        />
      </div>

      {applications.length === 0 ? (
        <EmptyState
          icon={TrendingUp}
          title="Nothing to measure yet"
          description="Insights are computed entirely from your own board — there are no sample figures here. Track an application and the pipeline, response rate and category breakdown fill in."
          action={
            <Button asChild>
              <Link href="/explore">Find something to apply to</Link>
            </Button>
          }
        />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <StageFunnel />
          <CategoryBreakdown />
        </div>
      )}

      <p className="text-[12px] text-muted-2">
        Every figure on this page is computed from your own tracked
        applications.
      </p>
    </div>
  );
}
