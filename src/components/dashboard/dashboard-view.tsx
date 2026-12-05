"use client";

import Link from "next/link";
import useSWR from "swr";
import { VerifyEmailBanner } from "@/components/auth/verify-banner";
import { ProfileCompletionCard } from "@/components/profile/completion-card";
import {
  ArrowRight,
  Bookmark,
  Clock,
  Compass,
  Database,
  LayoutDashboard,
  Send,
  Sparkles,
  UserPen,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { OrgMark } from "@/components/ui/opportunity-card";
import {
  Card,
  CardTitle,
  EmptyState,
  PageHeader,
  StatTile,
} from "@/components/ui/surface";
import { useApplications } from "@/hooks/use-applications";
import { useProfile } from "@/hooks/use-profile";
import { useSaved } from "@/hooks/use-saved";
import {
  describeDeadline,
  fetcher,
  type JobCard,
  type JobsResponse,
  type StatsResponse,
} from "@/lib/api";
import { toTypeKey } from "@/lib/enums";
import { STAGE_META, TYPE_META } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

/**
 * The dashboard.
 *
 * Every number here is counted from real rows — the user's own saved list and
 * tracker, plus catalog totals from `/api/stats`. There are no projections,
 * no match percentages and no "people like you" figures, because nothing in
 * the system measures any of those.
 */

/** Shown until a source is connected and the catalog has listings. */
function NoCatalog() {
  return (
    <EmptyState
      icon={Database}
      title="No opportunities yet"
      description="The catalog is empty. Once a source is connected and an ingestion run completes, listings appear here and across Discover."
      action={
        <Button variant="secondary" asChild>
          <Link href="/explore">Open Discover</Link>
        </Button>
      }
    />
  );
}

function DeadlineRow({ job }: { job: JobCard }) {
  const deadline = describeDeadline(job.deadline);
  const meta = TYPE_META[toTypeKey(job.type)];

  return (
    <Link
      href={`/opportunities/${job.id}`}
      className="flex items-center gap-3 rounded-xl border border-line bg-foreground/[0.02] p-3 transition-colors hover:border-line-strong"
    >
      <OrgMark mark={job.companyMark} className="size-9" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-foreground">
          {job.title}
        </p>
        <p className="truncate text-[12px] text-muted">
          {job.company}
          {meta ? ` · ${meta.label}` : ""}
        </p>
      </div>
      <span
        className={cn(
          "shrink-0 text-[12px] font-medium",
          deadline?.urgent ? "text-warn" : "text-muted-2",
        )}
      >
        {deadline?.label}
      </span>
    </Link>
  );
}

export function DashboardView() {
  const { profile, hasProfile, needsOnboarding } = useProfile();
  const { items: savedItems, count: savedCount } = useSaved();
  const { applications, countByStage } = useApplications();

  const { data: stats } = useSWR<StatsResponse>("/api/stats", fetcher, {
    revalidateOnFocus: false,
  });

  // Anything with a stated deadline inside a month, soonest first.
  const { data: closing } = useSWR<JobsResponse>(
    "/api/opportunities?sort=deadline&closing=30&limit=4",
    fetcher,
    { revalidateOnFocus: false },
  );

  const catalogEmpty = stats?.catalog.total === 0;

  const sent = applications.filter((a) => a.stage !== "interested").length;

  // Prefer deadlines from the shortlist — those are the ones the user chose.
  const savedClosing = savedItems
    .filter((j) => describeDeadline(j.deadline)?.urgent)
    .slice(0, 4);

  const deadlines =
    savedClosing.length > 0 ? savedClosing : (closing?.items ?? []).slice(0, 4);

  const recent = applications.slice(0, 5);
  const firstName = hasProfile ? profile.name.split(" ")[0] : null;

  const interviews = countByStage("interview");
  const offers = countByStage("offer");

  return (
    <div className="space-y-6">
      <VerifyEmailBanner />

      <PageHeader
        icon={LayoutDashboard}
        title={firstName ? `Hey ${firstName} 👋` : "Dashboard"}
        description={
          firstName
            ? "Where things stand right now."
            : "Your deadlines, pipeline and shortlist in one place."
        }
        action={
          <Button asChild>
            <Link href="/explore">
              Find something
              <ArrowRight />
            </Link>
          </Button>
        }
      />

      {/* Counted from the user's own rows. Nothing is estimated. */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Applications sent"
          value={sent}
          icon={Send}
          delta={`${applications.length} tracked in total`}
        />
        <StatTile
          label="Interviews"
          value={interviews}
          icon={Sparkles}
          delta={interviews > 0 ? "in progress" : "none booked"}
          tone={interviews > 0 ? "positive" : "neutral"}
        />
        <StatTile
          label="Saved"
          value={savedCount}
          icon={Bookmark}
          delta="on your shortlist"
        />
        <StatTile
          label="Offers"
          value={offers}
          icon={Sparkles}
          tone={offers > 0 ? "positive" : "neutral"}
        />
      </div>

      {catalogEmpty && <NoCatalog />}

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          {/* Deadlines */}
          <Card>
            <CardTitle
              icon={Clock}
              action={
                <Link
                  href="/saved"
                  className="text-[12.5px] text-muted transition-colors hover:text-foreground"
                >
                  View saved
                </Link>
              }
            >
              {savedClosing.length > 0
                ? "Closing from your shortlist"
                : "Closing soon"}
            </CardTitle>

            {deadlines.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-line px-3 py-8 text-center text-[13px] text-muted-2">
                {catalogEmpty
                  ? "Nothing to show until the catalog has listings."
                  : "Nothing with a stated deadline is closing in the next month."}
              </p>
            ) : (
              <div className="mt-4 space-y-2">
                {deadlines.map((job) => (
                  <DeadlineRow key={job.id} job={job} />
                ))}
              </div>
            )}
          </Card>

          {/* Pipeline */}
          <Card>
            <CardTitle
              icon={Send}
              action={
                <Link
                  href="/applications"
                  className="text-[12.5px] text-muted transition-colors hover:text-foreground"
                >
                  Open board
                </Link>
              }
            >
              Your pipeline
            </CardTitle>

            {recent.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-line px-3 py-8 text-center text-[13px] text-muted-2">
                Nothing tracked yet. Press Track on a listing to add it here.
              </p>
            ) : (
              <div className="mt-4 space-y-2">
                {recent.map((a) => {
                  const stage = STAGE_META[a.stage];

                  return (
                    <Link
                      key={a.id}
                      href={`/opportunities/${a.job.id}`}
                      className="flex items-center gap-3 rounded-xl border border-line bg-foreground/[0.02] p-3 transition-colors hover:border-line-strong"
                    >
                      <OrgMark mark={a.job.companyMark} className="size-9" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-foreground">
                          {a.job.title}
                        </p>
                        <p className="truncate text-[12px] text-muted">
                          {a.job.company}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                        <span
                          className={cn("size-2 rounded-full", stage?.dot)}
                        />
                        {stage?.label ?? a.stage}
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-5">
          {needsOnboarding ? (
            <Card>
              <CardTitle icon={UserPen}>Finish setting up</CardTitle>
              <p className="mt-3 text-[13px] leading-relaxed text-muted">
                Three short steps, all skippable. Telling us your batch,
                branch and CGPA is what turns &ldquo;can&rsquo;t tell&rdquo;
                into a real eligibility answer.
              </p>
              <Button size="sm" className="mt-4 w-full" asChild>
                <Link href="/onboarding?next=/dashboard">Set up my profile</Link>
              </Button>
            </Card>
          ) : (
            <ProfileCompletionCard variant="compact" />
          )}

          <Card>
            <CardTitle icon={Compass}>Getting started</CardTitle>
            <ol className="mt-4 space-y-3">
              {[
                { done: hasProfile, label: "Fill in your profile" },
                { done: savedCount > 0, label: "Save your first opportunity" },
                { done: sent > 0, label: "Apply to something" },
                { done: interviews > 0, label: "Book an interview" },
              ].map((step, i) => (
                <li key={step.label} className="flex items-center gap-3">
                  <span
                    className={cn(
                      "grid size-6 shrink-0 place-items-center rounded-full border text-[11.5px] font-semibold",
                      step.done
                        ? "border-transparent bg-gradient-to-br from-brand-sky to-brand-violet text-white"
                        : "border-line bg-foreground/[0.03] text-muted-2",
                    )}
                  >
                    {i + 1}
                  </span>
                  <span
                    className={cn(
                      "text-[13px]",
                      step.done
                        ? "text-muted-2 line-through"
                        : "text-foreground",
                    )}
                  >
                    {step.label}
                  </span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </div>
  );
}
