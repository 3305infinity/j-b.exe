"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import {
  CircleHelp,
  CircleSlash,
  Quote,
  ShieldCheck,
  ShieldQuestion,
  UserPen,
} from "lucide-react";

import { useRequireAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/surface";
import {
  fetcher,
  type EligibilityCheck,
  type EligibilityResponse,
  type EligibilityVerdict,
} from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * Personalised eligibility for one listing.
 *
 * The distinction this panel exists to protect — and the reason it is a
 * panel rather than a badge — is that two different failures look the same
 * if you flatten them:
 *
 *   "You do not meet a stated requirement"   -> INELIGIBLE, blocker named
 *   "We cannot check a stated requirement"   -> INSUFFICIENT_INFO, field named
 *
 * A job restricted to the 2027 batch, read against a profile with no
 * graduation year, is not a pass and not a rejection. It is unknown, and the
 * honest thing to show is which field would answer it.
 *
 * There is no match percentage here and there never will be. Skill overlap
 * is shown separately, labelled advisory, and does not move the verdict:
 * the employer decides what is required, and we are not going to put a
 * number on somebody's chances that we cannot justify.
 */

const VERDICT: Record<
  EligibilityVerdict,
  {
    label: string;
    icon: typeof ShieldCheck;
    ring: string;
    text: string;
    bg: string;
  }
> = {
  ELIGIBLE: {
    label: "Eligible",
    icon: ShieldCheck,
    ring: "border-emerald-400/30",
    text: "text-emerald-300",
    bg: "bg-emerald-400/[0.07]",
  },
  PROBABLY_ELIGIBLE: {
    label: "Probably eligible",
    icon: ShieldQuestion,
    ring: "border-sky-400/30",
    text: "text-sky-300",
    bg: "bg-sky-400/[0.07]",
  },
  INELIGIBLE: {
    label: "Not eligible",
    icon: CircleSlash,
    ring: "border-rose-400/30",
    text: "text-rose-300",
    bg: "bg-rose-400/[0.07]",
  },
  INSUFFICIENT_INFO: {
    label: "Can't tell yet",
    icon: CircleHelp,
    ring: "border-amber-400/30",
    text: "text-amber-300",
    bg: "bg-amber-400/[0.07]",
  },
};

/** Human labels for the engine's field keys. */
const FIELD_LABEL: Record<string, string> = {
  gradYear: "graduation year",
  gradBatches: "graduation year",
  cgpa: "CGPA",
  minCgpa: "CGPA",
  backlogs: "backlog count",
  maxBacklogs: "backlog count",
  degree: "degree",
  degrees: "degree",
  branch: "branch",
  branches: "branch",
  experienceYears: "years of experience",
  minExperienceYears: "years of experience",
};

function label(key: string): string {
  return FIELD_LABEL[key] ?? key;
}

function CheckRow({ check }: { check: EligibilityCheck }) {
  const tone =
    check.outcome === "fail"
      ? "text-rose-300"
      : check.outcome === "pass"
        ? "text-emerald-300"
        : "text-amber-300";

  return (
    <li className="border-b border-line py-2.5 last:border-b-0">
      <div className="flex items-start gap-2">
        <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", {
          "bg-rose-400": check.outcome === "fail",
          "bg-emerald-400": check.outcome === "pass",
          "bg-amber-400": check.outcome === "unknown",
        })} />
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] leading-relaxed text-muted">
            <span className={cn("font-medium", tone)}>
              {label(check.criterion)}
            </span>{" "}
            — {check.reason}
          </p>

          {(check.required || check.candidate) && (
            <p className="mt-0.5 text-[11.5px] text-muted-2">
              {check.required && <>Needs {check.required}. </>}
              {check.candidate && <>You have {check.candidate}.</>}
            </p>
          )}

          {/* The employer's own words, so the requirement can be checked
              against the posting rather than taken on trust. */}
          {check.evidence && (
            <p className="mt-1 flex gap-1.5 text-[11px] italic leading-relaxed text-muted-2">
              <Quote className="mt-0.5 size-2.5 shrink-0" />
              <span>&ldquo;{check.evidence.trim()}&rdquo;</span>
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

export function EligibilityPanel({ jobId }: { jobId: string }) {
  const { isSignedIn, isLoading: authLoading, redirectToLogin } =
    useRequireAuth();

  const { data, error, isLoading } = useSWR<EligibilityResponse>(
    isSignedIn ? `/api/jobs/${jobId}/eligibility` : null,
    fetcher,
    { revalidateOnFocus: false },
  );

  if (authLoading) {
    return (
      <Card>
        <div className="h-24 animate-pulse rounded-lg bg-foreground/[0.04]" />
      </Card>
    );
  }

  if (!isSignedIn) {
    return (
      <Card>
        <CardTitle>
          <ShieldQuestion className="size-4 text-muted-2" />
          Am I eligible?
        </CardTitle>
        <p className="mt-3 text-[13px] leading-relaxed text-muted">
          Sign in and add your graduation year, degree and branch, and
          we&apos;ll check this posting&apos;s stated requirements against
          them — and tell you which ones we can&apos;t check.
        </p>
        <Button size="sm" className="mt-4 w-full" onClick={redirectToLogin}>
          Sign in to check
        </Button>
      </Card>
    );
  }

  if (isLoading) {
    return (
      <Card>
        <div className="h-24 animate-pulse rounded-lg bg-foreground/[0.04]" />
      </Card>
    );
  }

  if (error || !data) {
    return (
      <Card>
        <CardTitle>
          <ShieldQuestion className="size-4 text-muted-2" />
          Eligibility
        </CardTitle>
        <p className="mt-3 text-[12.5px] text-muted-2">
          {error instanceof Error
            ? error.message
            : "Could not work out eligibility for this listing."}
        </p>
      </Card>
    );
  }

  if (!data.extracted) {
    return (
      <Card>
        <CardTitle>
          <ShieldQuestion className="size-4 text-muted-2" />
          Eligibility
        </CardTitle>
        <p className="mt-3 text-[12.5px] leading-relaxed text-muted-2">
          This listing hasn&apos;t been analysed yet, so we don&apos;t know
          what it requires. Read the original posting above.
        </p>
      </Card>
    );
  }

  const verdict = VERDICT[data.verdict];
  const Icon = verdict.icon;

  const passes = data.checks.filter((c) => c.outcome === "pass");

  return (
    <Card>
      <CardTitle>
        <Icon className={cn("size-4", verdict.text)} />
        Am I eligible?
      </CardTitle>

      <div
        className={cn(
          "mt-3 rounded-xl border p-3.5",
          verdict.ring,
          verdict.bg,
        )}
      >
        <p className={cn("text-[14px] font-semibold", verdict.text)}>
          {verdict.label}
        </p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
          {data.summary}
        </p>
      </div>

      {/* Hard blockers first, and kept visually distinct from unknowns. */}
      {data.blockers.length > 0 && (
        <div className="mt-4">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-rose-300">
            Why not
          </p>
          <ul className="mt-1">
            {data.blockers.map((c) => (
              <CheckRow key={c.criterion} check={c} />
            ))}
          </ul>
        </div>
      )}

      {data.unknowns.length > 0 && (
        <div className="mt-4">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-amber-300">
            Can&apos;t check
          </p>
          <ul className="mt-1">
            {data.unknowns.map((c) => (
              <CheckRow key={c.criterion} check={c} />
            ))}
          </ul>

          {data.missingProfileFields.length > 0 && (
            <div className="mt-3 rounded-lg border border-line bg-foreground/[0.02] p-3">
              <p className="text-[12px] leading-relaxed text-muted">
                Add your{" "}
                <span className="text-foreground">
                  {data.missingProfileFields.map(label).join(", ")}
                </span>{" "}
                and we can give you a real answer on this one.
              </p>
              <Button size="sm" variant="secondary" className="mt-2.5" asChild>
                <Link href="/profile">
                  <UserPen />
                  Update profile
                </Link>
              </Button>
            </div>
          )}
        </div>
      )}

      {passes.length > 0 && (
        <div className="mt-4">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-emerald-300">
            You meet
          </p>
          <ul className="mt-1">
            {passes.map((c) => (
              <CheckRow key={c.criterion} check={c} />
            ))}
          </ul>
        </div>
      )}

      {/* Advisory. Deliberately below the verdict, and never a percentage. */}
      {(data.skillOverlap.matched.length > 0 ||
        data.skillOverlap.missingRequired.length > 0) && (
        <div className="mt-4 border-t border-line pt-4">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.08em] text-muted-2">
            Skill overlap
          </p>
          <p className="mt-1 text-[11.5px] leading-relaxed text-muted-2">
            For your information only. Skills do not affect the verdict above —
            the employer decides what is required, and this is not a score.
          </p>

          {data.skillOverlap.matched.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {data.skillOverlap.matched.map((s) => (
                <span
                  key={s}
                  className="rounded-md border border-emerald-400/25 bg-emerald-400/[0.07] px-2 py-0.5 text-[11.5px] text-emerald-200/90"
                >
                  {s}
                </span>
              ))}
            </div>
          )}

          {data.skillOverlap.missingRequired.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {data.skillOverlap.missingRequired.map((s) => (
                <span
                  key={s}
                  className="rounded-md border border-line bg-foreground/[0.03] px-2 py-0.5 text-[11.5px] text-muted-2"
                >
                  {s}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
