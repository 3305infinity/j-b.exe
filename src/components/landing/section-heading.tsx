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
      <span className="inline-flex items-center gap-2 rounded-full border border-line bg-foreground/[0.04] px-3 py-1 text-[12px] font-medium uppercase tracking-[0.14em] text-muted-2">
        {Icon && <Icon className="size-3.5 text-brand-sky" />}
        {eyebrow}
      </span>

      <h2 className="mt-4 text-[clamp(28px,3.4vw,40px)] font-bold leading-[1.12] tracking-[-0.025em] text-foreground">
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
