"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";

import { cn } from "@/lib/utils";

/** The card every auth form sits in. */
export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-line bg-surface/80 p-6 backdrop-blur-xl sm:p-7">
      <h1 className="text-[20px] font-semibold leading-tight text-foreground">
        {title}
      </h1>
      {description && (
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">
          {description}
        </p>
      )}

      <div className="mt-6">{children}</div>

      {footer && (
        <div className="mt-6 border-t border-line pt-5 text-center text-[13px] text-muted">
          {footer}
        </div>
      )}
    </div>
  );
}

/**
 * Inline feedback.
 *
 * Three distinct tones, because "we could not reach the server", "that
 * password is wrong" and "check your email" lead a person to three different
 * next actions, and a single grey box flattens them.
 */
export function Notice({
  tone,
  title,
  children,
}: {
  tone: "error" | "success" | "info";
  title?: string;
  children: React.ReactNode;
}) {
  const Icon =
    tone === "error" ? AlertTriangle : tone === "success" ? CheckCircle2 : Info;

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "mb-5 flex gap-2.5 rounded-xl border p-3",
        tone === "error" && "border-rose-400/30 bg-rose-400/[0.07]",
        tone === "success" && "border-emerald-400/30 bg-emerald-400/[0.07]",
        tone === "info" && "border-line bg-foreground/[0.03]",
      )}
    >
      <Icon
        className={cn(
          "mt-0.5 size-4 shrink-0",
          tone === "error" && "text-rose-300",
          tone === "success" && "text-emerald-300",
          tone === "info" && "text-muted-2",
        )}
      />
      <div className="min-w-0 text-[12.5px] leading-relaxed">
        {title && (
          <p
            className={cn(
              "font-medium",
              tone === "error" && "text-rose-200",
              tone === "success" && "text-emerald-200",
              tone === "info" && "text-foreground",
            )}
          >
            {title}
          </p>
        )}
        <div className="text-muted">{children}</div>
      </div>
    </div>
  );
}

/** A labelled field with its own error slot. */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label
        htmlFor={htmlFor}
        className="mb-1.5 block text-[12.5px] font-medium text-foreground"
      >
        {label}
      </label>
      {children}
      {error ? (
        <p className="mt-1.5 text-[11.5px] text-rose-300">{error}</p>
      ) : hint ? (
        <p className="mt-1.5 text-[11.5px] text-muted-2">{hint}</p>
      ) : null}
    </div>
  );
}
