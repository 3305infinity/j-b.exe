import * as React from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/* ------------------------------- Card ---------------------------------- */

export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "rounded-2xl border border-line bg-surface p-5",
        className,
      )}
      {...props}
    />
  );
}

export function CardTitle({
  className,
  icon: Icon,
  action,
  children,
}: {
  className?: string;
  icon?: LucideIcon;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3", className)}>
      <h2 className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
        {Icon && <Icon className="size-4 text-brand-sky" />}
        {children}
      </h2>
      {action}
    </div>
  );
}

/* ----------------------------- Page header ------------------------------ */

export function PageHeader({
  title,
  description,
  icon: Icon,
  action,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2.5 text-[26px] font-bold tracking-[-0.025em] text-foreground sm:text-[30px]">
          {Icon && <Icon className="size-6 text-brand-sky" />}
          {title}
        </h1>
        {description && (
          <p className="mt-2 max-w-[640px] text-[14.5px] leading-relaxed text-muted">
            {description}
          </p>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/* ------------------------------ Skeleton -------------------------------- */

export function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "animate-pulse rounded-lg bg-foreground/[0.07]",
        className,
      )}
      {...props}
    />
  );
}

/** Matches the shape of an opportunity card while data loads. */
export function OpportunityCardSkeleton() {
  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <div className="flex items-start gap-3.5">
        <Skeleton className="size-11 rounded-lg" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      </div>
      <div className="mt-4 flex gap-1.5">
        <Skeleton className="h-5 w-20 rounded-full" />
        <Skeleton className="h-5 w-16 rounded-full" />
      </div>
      <div className="mt-4 space-y-2">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-2/3" />
      </div>
      <div className="mt-5 flex items-center justify-between border-t border-line pt-4">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-8 w-20 rounded-lg" />
      </div>
    </div>
  );
}

/* ----------------------------- Empty state ------------------------------ */

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "grid place-items-center rounded-2xl border border-dashed border-line-strong bg-surface/40 px-6 py-16 text-center",
        className,
      )}
    >
      <div className="grid size-12 place-items-center rounded-xl border border-line bg-foreground/[0.03]">
        <Icon className="size-5 text-muted-2" />
      </div>
      <p className="mt-4 text-[15px] font-semibold text-foreground">{title}</p>
      <p className="mt-1.5 max-w-[400px] text-[13.5px] leading-relaxed text-muted">
        {description}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/* ------------------------------- Stat tile ------------------------------- */

export function StatTile({
  label,
  value,
  delta,
  icon: Icon,
  tone = "neutral",
}: {
  label: string;
  value: React.ReactNode;
  delta?: string;
  icon?: LucideIcon;
  tone?: "neutral" | "positive" | "warning";
}) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-medium text-muted">{label}</p>
        {Icon && <Icon className="size-4 text-muted-2" />}
      </div>
      <p className="mt-3 text-[28px] font-bold leading-none tracking-tight text-foreground">
        {value}
      </p>
      {delta && (
        <p
          className={cn(
            "mt-2 text-[12.5px]",
            tone === "positive" && "text-ok",
            tone === "warning" && "text-warn",
            tone === "neutral" && "text-muted-2",
          )}
        >
          {delta}
        </p>
      )}
    </div>
  );
}

/* -------------------------------- Avatar -------------------------------- */

export function Avatar({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const initials =
    name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0])
      .join("")
      .toUpperCase() || "?";

  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-brand-sky to-brand-violet text-[12px] font-bold text-white",
        className,
      )}
    >
      {initials}
    </span>
  );
}

/** Matches the shape of the opportunity detail page while it streams. */
export function OpportunityDetailSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-4 w-32" />

      <div className="rounded-2xl border border-line bg-surface p-6">
        <div className="flex gap-5">
          <Skeleton className="size-14 rounded-lg" />
          <div className="flex-1 space-y-3">
            <Skeleton className="h-5 w-24 rounded-full" />
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-full" />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-16 rounded-xl" />
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="space-y-5">
          <Skeleton className="h-48 rounded-2xl" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
        <div className="space-y-5">
          <Skeleton className="h-32 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      </div>
    </div>
  );
}
