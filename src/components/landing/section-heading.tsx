import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

export function SectionHeading({
  eyebrow,
  icon: Icon,
  title,
  description,
  align = "left",
  className,
}: {
  eyebrow: string;
  icon?: LucideIcon;
  title: React.ReactNode;
  description?: string;
  align?: "left" | "center";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "max-w-[620px]",
        align === "center" && "mx-auto text-center",
        className,
      )}
    >
      {/*
        A rule and a word, not a pill. The bordered capsule on every
        heading was the single most template-looking thing on the page —
        it is the shape every generated landing section wears.
      */}
      <span className="inline-flex items-center gap-2.5 text-[11.5px] font-semibold uppercase tracking-[0.18em] text-muted-2">
        {Icon ? (
          <Icon className="size-3.5 text-brand-sky" />
        ) : (
          <span aria-hidden="true" className="h-px w-6 bg-line-strong" />
        )}
        {eyebrow}
      </span>

      {/*
        The display serif. Weight stays at 400 — Instrument Serif has no
        bold, and faking one with a synthetic weight is exactly the kind
        of detail that makes type look machine-set.
      */}
      <h2 className="mt-3 font-display text-[clamp(32px,4vw,52px)] font-normal leading-[1.06] tracking-[-0.02em] text-foreground">
        {title}
      </h2>

      {description && (
        <p className="mt-3.5 text-[15.5px] leading-relaxed text-muted">
          {description}
        </p>
      )}
    </div>
  );
}
