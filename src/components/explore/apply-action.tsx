"use client";

import * as React from "react";
import { Check, ExternalLink, X } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { useApplications } from "@/hooks/use-applications";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";

/**
 * Apply, and the question that follows it.
 *
 * Opening an employer's form is not the same as having applied — people
 * change their mind on the application page all the time — so clicking this
 * link **writes nothing**. It opens the posting in a new tab and then asks.
 *
 * Only the user's answer creates or advances a tracker row. That keeps the
 * board a record of what they did rather than what they intended, which is
 * the whole reason to have a board at all.
 *
 * The prompt is skipped entirely for signed-out visitors: they can still
 * apply, they just have nowhere to track it yet, and interrupting them with
 * a login wall on the way out would be hostile.
 */
export function ApplyAction({
  jobId,
  applicationUrl,
  label,
  size = "sm",
  className,
}: {
  jobId: string;
  applicationUrl: string;
  label: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const { track, setStage, byOpportunity } = useApplications();
  const { isSignedIn } = useAuth();
  const { toast } = useToast();

  const [asking, setAsking] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const tracked = byOpportunity(jobId);
  const alreadyApplied = tracked && tracked.stage !== "interested";

  async function confirmApplied() {
    setBusy(true);
    try {
      if (tracked) {
        await setStage(tracked.id, "applied");
      } else {
        // Creates the row straight at Applied, which stamps the date.
        await track(jobId, "applied");
      }
      setAsking(false);
      toast("Marked as applied", "It's on your board under Applied.");
    } catch (error) {
      toast(
        "Could not update your board",
        error instanceof Error ? error.message : "Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size={size} asChild className={className}>
        <a
          href={applicationUrl}
          target="_blank"
          rel="noopener noreferrer"
          /*
           * Records a click-through, and nothing stronger.
           *
           * The comment this replaces said "nothing is written here", and
           * the reasoning behind it still holds completely: opening an
           * employer's form is not applying, so this must never create or
           * advance a tracker row. Only the reader's answer to the prompt
           * below does that.
           *
           * What is written is one click-through row, which is counted and
           * displayed separately from confirmed applications and is never
           * labelled as one. It is fire-and-forget with `keepalive`, so the
           * request survives the tab losing focus to the new window and a
           * failure cannot delay or block the navigation.
           */
          onClick={() => {
            void fetch(`/api/opportunities/${jobId}/apply-click`, {
              method: "POST",
              keepalive: true,
            }).catch(() => {
              // Never surfaced. The reader is on their way to an employer.
            });

            if (isSignedIn && !alreadyApplied) setAsking(true);
          }}
        >
          {label}
          <ExternalLink />
        </a>
      </Button>

      {asking && (
        <div
          role="status"
          className="mt-3 flex w-full flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-brand/[0.07] px-3 py-2.5"
        >
          <p className="min-w-0 flex-1 text-[12.5px] text-muted">
            Did you finish applying?{" "}
            <span className="text-muted-2">
              We only record it if you say so.
            </span>
          </p>

          <div className="flex shrink-0 gap-1.5">
            <Button size="sm" onClick={confirmApplied} disabled={busy}>
              <Check />
              {busy ? "Saving…" : "Yes, I applied"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setAsking(false)}
              disabled={busy}
              aria-label="Dismiss"
            >
              <X />
              Not yet
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

/** Wraps a row of actions so the follow-up prompt can span its full width. */
export function ApplyActionRow({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {children}
    </div>
  );
}
