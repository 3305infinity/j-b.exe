"use client";

import Link from "next/link";
import { Check, Sparkles } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/surface";
import { useProfile } from "@/hooks/use-profile";
import { profileCompletion } from "@/lib/profile-completion";
import { cn } from "@/lib/utils";

/**
 * Profile completeness, stated without nagging.
 *
 * Two rules shape this component:
 *
 *  1. It never blocks. There is no "finish your profile to continue" — the
 *     catalog, search, saving and tracking all work at 0%.
 *  2. It says what each gap costs, concretely. "60% complete" on its own is
 *     a guilt-trip; "we can't check CGPA requirements without your CGPA" is
 *     information someone can act on, or reasonably decide to ignore.
 */
export function ProfileCompletionCard({
  variant = "full",
}: {
  /** "compact" is the dashboard nudge; "full" is the profile page panel. */
  variant?: "full" | "compact";
}) {
  const { profile, isLoading } = useProfile();
  const completion = profileCompletion(profile);

  if (isLoading) {
    return (
      <Card>
        <div className="h-20 animate-pulse rounded-lg bg-foreground/[0.04]" />
      </Card>
    );
  }

  // Nothing to nudge about.
  if (variant === "compact" && completion.isComplete) return null;

  const tone =
    completion.percent >= 80
      ? "text-emerald-300"
      : completion.percent >= 40
        ? "text-brand-sky"
        : "text-amber-300";

  return (
    <Card>
      <CardTitle>
        <Sparkles className="size-4 text-muted-2" />
        Your profile
      </CardTitle>

      <div className="mt-3 flex items-center gap-3">
        <span className={cn("text-[22px] font-semibold leading-none", tone)}>
          {completion.percent}%
        </span>
        <div className="min-w-0 flex-1">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-foreground/[0.08]"
            role="progressbar"
            aria-valuenow={completion.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Profile completeness"
          >
            <div
              className="h-full rounded-full bg-gradient-to-r from-brand-sky to-brand-violet transition-[width] duration-500"
              style={{ width: `${Math.max(completion.percent, 2)}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11.5px] text-muted-2">
            {completion.filled} of {completion.total} filled in
          </p>
        </div>
      </div>

      {completion.isComplete ? (
        <p className="mt-3 flex items-center gap-1.5 text-[12.5px] text-muted">
          <Check className="size-3.5 text-emerald-300" />
          Everything we can use is filled in.
        </p>
      ) : (
        <>
          <p className="mt-3 text-[12.5px] leading-relaxed text-muted">
            {completion.missingForEligibility.length > 0 ? (
              <>
                Nothing is blocked — but without{" "}
                <span className="text-foreground">
                  {completion.missingForEligibility
                    .map((f) => f.label.toLowerCase())
                    .join(", ")}
                </span>
                , some listings will say &ldquo;can&rsquo;t tell&rdquo; instead
                of giving you a straight answer.
              </>
            ) : (
              <>
                Everything the eligibility checks need is filled in. The rest is
                optional.
              </>
            )}
          </p>

          {variant === "full" && (
            <ul className="mt-4 space-y-2 border-t border-line pt-3">
              {completion.fields.map((field) => (
                <li key={String(field.key)} className="flex items-start gap-2">
                  <span
                    className={cn(
                      "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border",
                      field.filled
                        ? "border-transparent bg-emerald-400/20 text-emerald-300"
                        : "border-line text-transparent",
                    )}
                    aria-hidden="true"
                  >
                    <Check className="size-2.5" />
                  </span>
                  <div className="min-w-0">
                    <p
                      className={cn(
                        "text-[12.5px]",
                        field.filled ? "text-muted-2" : "text-foreground",
                      )}
                    >
                      {field.label}
                      <span className="sr-only">
                        {field.filled ? " — filled in" : " — not filled in"}
                      </span>
                    </p>
                    {!field.filled && (
                      <p className="text-[11.5px] leading-relaxed text-muted-2">
                        {field.unlocks}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          {variant === "compact" && (
            <Button size="sm" variant="secondary" className="mt-4 w-full" asChild>
              <Link href="/profile">Fill in the rest</Link>
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
