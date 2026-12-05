"use client";

import * as React from "react";
import { MailWarning } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { sendVerificationEmail } from "@/lib/auth-client";

/**
 * Shown while an account's email is unconfirmed.
 *
 * Verification is not a gate here — sign-in works without it — so this is
 * informational rather than a wall. That is deliberate: this build has no
 * mail provider, and locking people out behind an email that is printed to a
 * server log would make the product unusable for everyone but its operator.
 *
 * The banner says exactly that, rather than sending a user off to watch an
 * inbox that will stay empty.
 */
export function VerifyEmailBanner() {
  const { user } = useAuth();
  const [state, setState] = React.useState<"idle" | "sending" | "sent">("idle");

  if (!user || user.emailVerified) return null;

  async function resend() {
    if (!user) return;
    setState("sending");
    await sendVerificationEmail({ email: user.email, callbackURL: "/dashboard" });
    setState("sent");
  }

  return (
    <div className="mb-5 flex flex-wrap items-start gap-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] p-3.5">
      <MailWarning className="mt-0.5 size-4 shrink-0 text-amber-300" />

      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-amber-200">
          Confirm your email address
        </p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
          We sent a link to{" "}
          <span className="text-foreground">{user.email}</span>. Nothing is
          locked until you confirm — this just proves the address is yours.
        </p>
        <p className="mt-1 text-[11.5px] leading-relaxed text-muted-2">
          This build has no mail provider configured, so the link is printed
          to the server log instead of being sent.
        </p>
      </div>

      <Button
        size="sm"
        variant="secondary"
        onClick={resend}
        disabled={state !== "idle"}
      >
        {state === "sending"
          ? "Sending…"
          : state === "sent"
            ? "Link regenerated"
            : "Resend"}
      </Button>
    </div>
  );
}
