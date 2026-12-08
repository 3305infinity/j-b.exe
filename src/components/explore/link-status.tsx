"use client";

import { AlertTriangle, Link2Off } from "lucide-react";

import type { JobCard } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * Warns before someone clicks a link we know is broken.
 *
 * Only the two verdicts that are genuinely known-bad render anything.
 * PENDING, BLOCKED and UNREACHABLE all mean "we could not tell", and
 * putting a warning on those would train people to ignore the warning —
 * which is worse than showing nothing, because then the real ones get
 * ignored too.
 */
export function LinkWarning({
  link,
  className,
}: {
  link: JobCard["link"];
  className?: string;
}) {
  if (link.status !== "DEAD" && link.status !== "REDIRECTED") return null;

  const dead = link.status === "DEAD";
  const Icon = dead ? Link2Off : AlertTriangle;

  return (
    <p
      role="status"
      title={link.note ?? undefined}
      className={cn(
        "inline-flex items-center gap-1.5 text-[11.5px]",
        dead ? "text-rose-300" : "text-amber-300",
        className,
      )}
    >
      <Icon className="size-3 shrink-0" />
      {dead
        ? "This link no longer works"
        : "This link no longer reaches the posting"}
    </p>
  );
}
