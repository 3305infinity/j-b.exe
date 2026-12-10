import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold transition-[color,background-color,border-color,box-shadow,transform] outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        // Solid brand with one hairline highlight. The gradient plus a
        // 40px coloured drop shadow was the button equivalent of the
        // glowing cards: it read as a render, not a control.
        primary:
          "relative overflow-hidden bg-brand text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.2)] hover:bg-brand-soft active:scale-[0.985]",
        secondary:
          "border border-line-strong bg-foreground/[0.04] text-foreground hover:bg-foreground/[0.08] active:scale-[0.985]",
        ghost:
          "text-muted hover:bg-foreground/[0.06] hover:text-foreground active:scale-[0.985]",
        solid:
          "bg-foreground text-background hover:opacity-90 active:scale-[0.985]",
        outline:
          "border border-line bg-transparent text-foreground hover:border-line-strong hover:bg-foreground/[0.04]",
      },
      size: {
        sm: "h-9 px-3.5 text-sm [&_svg]:size-4",
        md: "h-10 px-4 text-sm [&_svg]:size-4",
        lg: "h-14 px-8 text-[17px] [&_svg]:size-[18px]",
        icon: "size-10 px-0 [&_svg]:size-[18px]",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  /** Render the child element instead of a <button> — use for links. */
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { buttonVariants };
