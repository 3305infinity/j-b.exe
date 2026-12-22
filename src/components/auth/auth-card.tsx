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
          tone === "error" && "text-danger",
          tone === "success" && "text-ok",
          tone === "info" && "text-muted",
        )}
      />
      <div className="min-w-0 text-[12.5px] leading-relaxed">
        {title && (
          <p
            className={cn(
              "font-medium",
              tone === "error" && "text-danger-strong",
              tone === "success" && "text-ok",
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

/**
 * A labelled field with its own error slot.
 *
 * The label is a real, persistent `<label>` rather than a placeholder.
 * Placeholder-as-label disappears the moment the user types, which leaves
 * anyone who looks away mid-form — or who is using autofill, or a screen
 * magnifier — with an unlabelled box.
 *
 * ## The aria wiring is the point
 *
 * The hint and error used to render as loose paragraphs that no assistive
 * technology connected to the input: a screen reader announced "Email,
 * edit text" and nothing about what had gone wrong. The control is now
 * cloned with `aria-invalid` and an `aria-describedby` pointing at
 * whichever of hint/error/extra description is actually present, so the
 * error is read out as part of the field.
 *
 * `describedBy` lets a caller attach something it renders itself — the
 * password checklist, which has to live outside this component because it
 * sits below the show/hide control.
 */
export function Field({
  label,
  htmlFor,
  hint,
  error,
  describedBy,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string;
  /** Extra element ids to announce with the field. */
  describedBy?: string;
  children: React.ReactNode;
}) {
  const errorId = `${htmlFor}-error`;
  const hintId = `${htmlFor}-hint`;

  const described =
    [error ? errorId : null, hint ? hintId : null, describedBy || null]
      .filter(Boolean)
      .join(" ") || undefined;

  /*
   * Only a single element child can carry these. Anything else (a
   * fragment, a string) is rendered untouched rather than crashing — the
   * aria wiring is an improvement, not a precondition.
   */
  const control = React.isValidElement(children)
    ? React.cloneElement(
        children as React.ReactElement<{
          "aria-invalid"?: boolean;
          "aria-describedby"?: string;
        }>,
        {
          "aria-invalid": error ? true : undefined,
          "aria-describedby": described,
        },
      )
    : children;

  return (
    <div>
      <label
        htmlFor={htmlFor}
        className="mb-1.5 block text-[12.5px] font-medium text-foreground"
      >
        {label}
      </label>
      {control}
      {error ? (
        <p id={errorId} className="mt-1.5 text-[11.5px] text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="mt-1.5 text-[11.5px] text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
