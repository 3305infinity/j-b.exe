"use client";

import Link from "next/link";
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
  getClosingSoon,
  getOpportunities,
  isCatalogEmpty,
} from "@/lib/repository";
import { STAGE_META, TYPE_META } from "@/lib/taxonomy";
import { cn, formatDeadline, hasDeadline, isUrgent } from "@/lib/utils";

/** Shown until a source is connected and the catalog has listings. */
function NoCatalog() {
  return (
    <EmptyState
      icon={Database}
      title="No opportunities yet"
      description="The catalog is empty — no sources are connected. Once a scraper adapter is registered and an ingestion run completes, listings appear here and across Discover."
      action={
        <Button variant="secondary" asChild>
          <Link href="/explore">Open Discover</Link>
        </Button>
      }
    />
  );
}

export function DashboardView() {
  const { profile, hasProfile } = useProfile();
  const { saved, count: savedCount } = useSaved();
  const { applications, countByStage } = useApplications();

  const catalogEmpty = isCatalogEmpty();

  const sent =
    countByStage("applied") +
    countByStage("assessment") +
    countByStage("interview") +
    countByStage("offer") +
    countByStage("rejected");

  // Prefer deadlines from the shortlist; fall back to whatever closes soonest.
  const savedClosing = getOpportunities(saved).filter(
    (o) => hasDeadline(o.deadlineInDays) && isUrgent(o.deadlineInDays),
  );
  const deadlines = (
    savedClosing.length > 0 ? savedClosing : getClosingSoon(4)
  )
    .filter((o) => hasDeadline(o.deadlineInDays))
    .slice(0, 4);

  const recent = applications.slice(0, 5);
  const firstName = hasProfile ? profile.name.split(" ")[0] : null;

  return (
    <div className="space-y-6">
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

      {/* Stats — all computed from real local state */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Applications sent"
          value={sent}
          icon={Send}
          delta={`${applications.length} tracked in total`}
        />
        <StatTile
          label="Interviews"
          value={countByStage("interview")}
          icon={Sparkles}
          delta={countByStage("interview") > 0 ? "in progress" : "none booked"}
          tone={countByStage("interview") > 0 ? "positive" : "neutral"}
        />
        <StatTile
          label="Saved"
          value={savedCount}
          icon={Bookmark}
          delta="on your shortlist"
        />
        <StatTile
          label="Offers"
          value={countByStage("offer")}
          icon={Sparkles}
          tone={countByStage("offer") > 0 ? "positive" : "neutral"}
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
                  : "Nothing closing soon."}
              </p>
            ) : (
              <div className="mt-4 space-y-2">
                {deadlines.map((o) => (
                  <Link
                    key={o.id}
                    href={`/opportunities/${o.id}`}
                    className="flex items-center gap-3 rounded-xl border border-line bg-foreground/[0.02] p-3 transition-colors hover:border-line-strong"
                  >
                    <OrgMark mark={o.companyMark} className="size-9" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium text-foreground">
                        {o.title}
                      </p>
                      <p className="truncate text-[12px] text-muted">
                        {o.company} · {TYPE_META[o.type].label}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 text-[12px] font-medium",
                        isUrgent(o.deadlineInDays) ? "text-warn" : "text-muted-2",
                      )}
                    >
                      {formatDeadline(o.deadlineInDays)}
                    </span>
                  </Link>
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
                Nothing tracked yet. Saving or applying to a listing adds it
                here.
              </p>
            ) : (
              <div className="mt-4 space-y-2">
                {recent.map((a) => {
                  const o = getOpportunities([a.opportunityId])[0];
                  if (!o) return null;
                  const stage = STAGE_META[a.stage];

                  return (
                    <div
                      key={a.id}
                      className="flex items-center gap-3 rounded-xl border border-line bg-foreground/[0.02] p-3"
                    >
                      <OrgMark mark={o.companyMark} className="size-9" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-medium text-foreground">
                          {o.title}
                        </p>
                        <p className="truncate text-[12px] text-muted">
                          {o.company}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                        <span className={cn("size-2 rounded-full", stage.dot)} />
                        {stage.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* Right column */}
        <div className="space-y-5">
          {!hasProfile && (
            <Card>
              <CardTitle icon={UserPen}>Set up your profile</CardTitle>
              <p className="mt-3 text-[13px] leading-relaxed text-muted">
                Adding your graduation year, branch and skills lets Discover
                filter to what you&apos;re actually eligible for.
              </p>
              <Button size="sm" className="mt-4 w-full" asChild>
                <Link href="/profile">Add your details</Link>
              </Button>
            </Card>
          )}

          <Card>
            <CardTitle icon={Compass}>Getting started</CardTitle>
            <ol className="mt-4 space-y-3">
              {[
                { done: hasProfile, label: "Fill in your profile" },
                { done: savedCount > 0, label: "Save your first opportunity" },
                { done: sent > 0, label: "Apply to something" },
                {
                  done: countByStage("interview") > 0,
                  label: "Book an interview",
                },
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
                      step.done ? "text-muted-2 line-through" : "text-foreground",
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
