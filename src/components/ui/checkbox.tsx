"use client";

import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import * as SwitchPrimitive from "@radix-ui/react-switch";
import { Check } from "lucide-react";

import { cn } from "@/lib/utils";

export const Checkbox = React.forwardRef<
  React.ComponentRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    className={cn(
      "grid size-[18px] shrink-0 place-items-center rounded-[5px] border border-line-strong outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50 data-[state=checked]:border-transparent data-[state=checked]:bg-gradient-to-br data-[state=checked]:from-brand-sky data-[state=checked]:to-brand-violet data-[state=checked]:text-white",
      className,
    )}
    {...props}
  >
    <CheckboxPrimitive.Indicator>
      <Check className="size-3" strokeWidth={3} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));
Checkbox.displayName = "Checkbox";

/** Checkbox plus label, the shape every filter row needs. */
export function CheckboxRow({
  checked,
  onCheckedChange,
  label,
  hint,
  count,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: React.ReactNode;
  hint?: string;
  count?: number;
}) {
  const id = React.useId();

  return (
    <div className="flex items-center gap-2.5 py-[3px]">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(v) => onCheckedChange(v === true)}
      />
      <label
        htmlFor={id}
        className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 text-[13px] text-muted transition-colors hover:text-foreground"
      >
        <span className="truncate">{label}</span>
        {hint && (
          <span className="shrink-0 text-[11.5px] text-muted-2">{hint}</span>
        )}
        {count !== undefined && (
          <span className="ml-auto shrink-0 text-[11.5px] text-muted-2">
            {count}
          </span>
        )}
      </label>
    </div>
  );
}

export const Switch = React.forwardRef<
  React.ComponentRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitive.Root
    ref={ref}
    className={cn(
      "relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full border border-line-strong bg-foreground/[0.06] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50 data-[state=checked]:border-transparent data-[state=checked]:bg-gradient-to-r data-[state=checked]:from-brand-sky data-[state=checked]:to-brand-violet",
      className,
    )}
    {...props}
  >
    <SwitchPrimitive.Thumb className="block size-[16px] translate-x-[3px] rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-[19px]" />
  </SwitchPrimitive.Root>
));
Switch.displayName = "Switch";
