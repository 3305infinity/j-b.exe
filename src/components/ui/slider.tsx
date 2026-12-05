"use client";

import * as React from "react";
import * as SliderPrimitive from "@radix-ui/react-slider";

import { cn } from "@/lib/utils";

/** Range slider. Pass a two-value array for a min/max range. */
export const Slider = React.forwardRef<
  React.ComponentRef<typeof SliderPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SliderPrimitive.Root
    ref={ref}
    className={cn(
      "relative flex w-full touch-none select-none items-center py-2",
      className,
    )}
    {...props}
  >
    <SliderPrimitive.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-foreground/[0.09]">
      <SliderPrimitive.Range className="absolute h-full bg-gradient-to-r from-brand-sky to-brand-violet" />
    </SliderPrimitive.Track>

    {(props.value ?? props.defaultValue ?? [0]).map((_, i) => (
      <SliderPrimitive.Thumb
        key={i}
        className="block size-4 rounded-full border-2 border-brand bg-background shadow-[0_2px_8px_rgb(0_0_0/0.4)] outline-none transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-brand/40"
      />
    ))}
  </SliderPrimitive.Root>
));
Slider.displayName = "Slider";
