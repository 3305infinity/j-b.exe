import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 rounded-full border font-medium [&_svg]:size-3",
  {
    variants: {
      variant: {
        default: "border-line bg-foreground/[0.05] text-muted",
        brand: "border-brand/35 bg-brand/15 text-brand-sky",
        urgent: "border-amber-400/30 bg-amber-400/10 text-warn",
        success: "border-emerald-400/30 bg-emerald-400/10 text-ok",
      },
      size: {
        sm: "px-2 py-0.5 text-[11px]",
        md: "px-2.5 py-1 text-xs",
      },
    },
    defaultVariants: { variant: "default", size: "sm" },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, size, ...props }: BadgeProps) {
  return (
    <span
      className={cn(badgeVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { badgeVariants };
