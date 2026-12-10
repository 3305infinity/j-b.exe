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
        Identical to the hero's eyebrow — same pill, same neutral border,
        same muted text, same brand-sky icon. The page reads as one thing
        only if its parts agree, and the hero is the part that was right.
        (An earlier pass replaced this with a rule-and-caps treatment,
        which looked fine on its own and wrong directly under the hero.)
      */}
      <span className="inline-flex items-center gap-2 rounded-full border border-line-strong bg-foreground/[0.04] px-3.5 py-1.5 text-[13px] text-muted">
        {Icon && <Icon className="size-3.5 text-brand-sky" />}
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
