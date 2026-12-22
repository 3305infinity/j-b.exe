"use client";

import * as React from "react";
import { Check, Circle } from "lucide-react";

import { PASSWORD_RULES } from "@/lib/password-rules";
import { cn } from "@/lib/utils";

/**
 * Live state of the rules the server actually enforces.
 *
 * ## Accessibility
 *
 * Colour is never the only signal: each row carries an icon that differs
 * in shape — a tick versus an empty circle — and a visually hidden "met" /
 * "not met" word, so the state survives both colourblindness and a screen
 * reader that announces nothing about colour.
 *
 * The list is a `role="list"` with `aria-live="polite"`, so a change is
 * announced without stealing focus from the field being typed into. It is
 * announced only once the user has typed something: an empty password is
 * not a failure, and reading out two unmet requirements the instant the
 * field is focused is noise.
 */
export function PasswordRequirements({
  password,
  id,
}: {
  password: string;
  id?: string;
}) {
  const started = password.length > 0;

  return (
    <ul
      id={id}
      aria-live="polite"
      className="mt-2 space-y-1"
    >
      {PASSWORD_RULES.map((rule) => {
        const met = rule.test(password);
        /*
         * Before the user types, every rule is "pending" rather than
         * "failed". Showing two red crosses on an untouched field reads
         * as having done something wrong by arriving.
         */
        const tone = !started
          ? "text-muted-2"
          : met
            ? "text-ok"
            : "text-warn";

        return (
          <li
            key={rule.id}
            className={cn("flex items-center gap-1.5 text-[11.5px]", tone)}
          >
            {met ? (
              <Check className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Circle className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{rule.label}</span>
            <span className="sr-only">
              {started ? (met ? "— met" : "— not met yet") : "— not checked yet"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
