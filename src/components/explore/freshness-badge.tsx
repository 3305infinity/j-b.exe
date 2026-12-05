"use client";

import { AlertTriangle, CircleCheck, Clock3, XCircle } from "lucide-react";

import type { Freshness } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * How current a listing is, stated rather than implied.
 *
 * A posting filled three weeks ago looks exactly like one from this morning
 * unless something says otherwise, and the whole cost of that silence lands
 * on the person writing the cover letter. So stale listings are flagged in
 * place rather than quietly mixed in — and the fresh case is shown quietly,
 * because a green tick on every card is noise.
 */

const STYLES: Record<
  Freshness["state"],
  { icon: typeof Clock3; className: string }
> = {
  fresh: { icon: CircleCheck, className: "text-emerald-300/80" },
  aging: { icon: Clock3, className: "text-muted-2" },
  stale: {
    icon: AlertTriangle,
    className: "text-amber-300 font-medium",
  },
  closed: {
    icon: XCircle,
    className: "text-rose-300 font-medium",
  },
};

export function FreshnessBadge({
  freshness,
  className,
}: {
  freshness: Freshness;
  className?: string;
}) {
  const style = STYLES[freshness.state];
  const Icon = style.icon;

  return (
    <span
      title={freshness.detail}
      className={cn(
        "inline-flex items-center gap-1 text-[11.5px]",
        style.className,
        className,
      )}
    >
      <Icon className="size-3 shrink-0" />
      {freshness.label}
    </span>
  );
}

/**
 * The louder version, for the detail page.
 *
 * Only renders for states that warrant interrupting someone — there is no
 * banner saying "this is fine".
 */
export function FreshnessNotice({ freshness }: { freshness: Freshness }) {
  if (freshness.state !== "stale" && freshness.state !== "closed") return null;

  const closed = freshness.state === "closed";
  const Icon = closed ? XCircle : AlertTriangle;

  return (
    <div
      role="status"
      className={cn(
        "flex gap-2.5 rounded-xl border p-3.5",
        closed
          ? "border-rose-400/30 bg-rose-400/[0.07]"
          : "border-amber-400/30 bg-amber-400/[0.07]",
      )}
    >
      <Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          closed ? "text-rose-300" : "text-amber-300",
        )}
      />
      <div className="min-w-0">
        <p
          className={cn(
            "text-[13px] font-medium",
            closed ? "text-rose-200" : "text-amber-200",
          )}
        >
          {closed ? "This listing is gone from its source" : "This might be stale"}
        </p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
          {freshness.detail}
        </p>
      </div>
    </div>
  );
}
