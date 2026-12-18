"use client";

import { Eye, MousePointerClick, UserCheck } from "lucide-react";

import { formatCount } from "@/lib/format-count";
import { cn } from "@/lib/utils";

/**
 * Views, confirmed applications and apply click-throughs on a card.
 *
 * ## The distinction this component exists to preserve
 *
 * "Applied" and "apply clicks" are different facts and are never merged.
 * Somebody opening an employer's form proves they were interested; only
 * their own later confirmation proves they applied. Labelling the first as
 * the second would overstate how competitive a listing is, which is exactly
 * the number a reader uses to decide whether to bother.
 *
 * So the two are separate items with separate words, and the tooltip on each
 * says what it counts.
 *
 * Zero is rendered, not hidden — see `lib/format-count.ts`.
 */

export interface EngagementSummary {
  views: number;
  applyClicks: number;
  confirmedApplications: number;
}

export function EngagementStats({
  engagement,
  className,
  showClicks = false,
}: {
  engagement: EngagementSummary;
  className?: string;
  /**
   * Apply clicks are off by default. On a card they are noise next to the
   * two numbers a reader actually weighs; the detail page turns them on,
   * where there is room to explain what they mean.
   */
  showClicks?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px] text-muted-2",
        className,
      )}
    >
      <span
        className="flex items-center gap-1.5"
        title="Unique people who opened this opportunity, counted once per person per day."
      >
        <Eye className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">{formatCount(engagement.views)}</span>
        <span>{engagement.views === 1 ? "view" : "views"}</span>
      </span>

      <span
        className="flex items-center gap-1.5"
        title="People who confirmed on J*B Finder that they applied. Not counted from clicks."
      >
        <UserCheck className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">
          {formatCount(engagement.confirmedApplications)}
        </span>
        <span>applied</span>
      </span>

      {showClicks && (
        <span
          className="flex items-center gap-1.5"
          title="People who opened the employer's application form. Opening a form is not the same as applying."
        >
          <MousePointerClick className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="tabular-nums">{formatCount(engagement.applyClicks)}</span>
          <span>apply {engagement.applyClicks === 1 ? "click" : "clicks"}</span>
        </span>
      )}
    </div>
  );
}
