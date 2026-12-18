"use client";

import * as React from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { formatCount } from "@/lib/format-count";
import { cn } from "@/lib/utils";

/**
 * Thumbs up / thumbs down on one opportunity.
 *
 * ## Optimistic, with a real rollback
 *
 * The counts move the instant the button is pressed, because a vote that
 * waits for a round trip feels broken. The previous state is captured first
 * and restored verbatim if the request fails, so a failed vote leaves the
 * UI exactly as it was rather than one short or one over.
 *
 * ## Why a request cannot be in flight twice
 *
 * `busy` gates the handler, so a double-click sends one request. That is a
 * UI nicety rather than the actual guarantee: the server resolves the toggle
 * from stored state, so even if two requests did arrive they would land on
 * the same final value rather than flipping twice.
 *
 * ## Accessibility
 *
 * Each button is a real `<button>` with an `aria-label` naming the action
 * and an `aria-pressed` saying whether this is the reader's current vote —
 * the counts alone do not convey that, and colour alone would not either.
 * Targets are 36px high so they are usable on a phone.
 */

export type VoteValue = "UP" | "DOWN";

export interface VoteState {
  up: number;
  down: number;
  mine: VoteValue | null;
}

export function VoteButtons({
  opportunityId,
  initial,
  size = "sm",
  className,
}: {
  opportunityId: string;
  initial: VoteState;
  size?: "sm" | "md";
  className?: string;
}) {
  const [state, setState] = React.useState<VoteState>(initial);
  const [busy, setBusy] = React.useState(false);
  const { toast } = useToast();

  /*
   * Re-sync when the server sends different numbers — a card can be
   * re-rendered with fresher props after a list refresh, and the local
   * optimistic copy must not win over newer truth.
   *
   * Adjusted during render rather than in an effect. An effect would
   * render once with the stale value and again with the fresh one, which
   * is the cascading-render pattern React explicitly warns about; this is
   * the documented way to reset state when a prop changes. The comparison
   * is on the values rather than the object, because the parent builds a
   * new object on every render.
   */
  const signature = `${initial.up}:${initial.down}:${initial.mine ?? "none"}`;
  const [syncedTo, setSyncedTo] = React.useState(signature);
  if (syncedTo !== signature) {
    setSyncedTo(signature);
    setState(initial);
  }

  async function vote(value: VoteValue) {
    if (busy) return;

    const previous = state;
    setState(predict(previous, value));
    setBusy(true);

    try {
      const response = await fetch(`/api/opportunities/${opportunityId}/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value }),
      });

      if (!response.ok) {
        setState(previous);
        if (response.status === 429) {
          toast("Slow down a moment", "You have voted on a lot of listings very quickly.");
        } else {
          toast("Could not save your vote", "Please try again.");
        }
        return;
      }

      // The server's numbers win: other people have been voting too.
      const fresh = (await response.json()) as VoteState;
      setState(fresh);
    } catch {
      setState(previous);
      toast("Could not save your vote", "Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const pad = size === "md" ? "h-9 px-3" : "h-8 px-2.5";

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <button
        type="button"
        onClick={() => void vote("UP")}
        disabled={busy}
        aria-pressed={state.mine === "UP"}
        aria-label={
          state.mine === "UP"
            ? `Remove your useful vote. ${state.up} people found this useful.`
            : `Mark as useful. ${state.up} people found this useful.`
        }
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border text-[12.5px] font-medium transition-colors",
          pad,
          state.mine === "UP"
            ? "border-brand/40 bg-brand/10 text-brand"
            : "border-line text-muted hover:bg-foreground/[0.04] hover:text-foreground",
          busy && "opacity-60",
        )}
      >
        <ThumbsUp className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">{formatCount(state.up)}</span>
      </button>

      <button
        type="button"
        onClick={() => void vote("DOWN")}
        disabled={busy}
        aria-pressed={state.mine === "DOWN"}
        aria-label={
          state.mine === "DOWN"
            ? `Remove your not-useful vote. ${state.down} people marked this not useful.`
            : `Mark as not useful. ${state.down} people marked this not useful.`
        }
        className={cn(
          "inline-flex items-center gap-1.5 rounded-md border text-[12.5px] font-medium transition-colors",
          pad,
          state.mine === "DOWN"
            ? "border-line-strong bg-foreground/[0.06] text-foreground"
            : "border-line text-muted hover:bg-foreground/[0.04] hover:text-foreground",
          busy && "opacity-60",
        )}
      >
        <ThumbsDown className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="tabular-nums">{formatCount(state.down)}</span>
      </button>
    </div>
  );
}

/**
 * What the counts become if the request succeeds.
 *
 * Mirrors the server's rules exactly — same value clears, different value
 * moves both counters — so the optimistic state and the authoritative one
 * agree, and the correction when the response lands is invisible.
 */
export function predict(previous: VoteState, value: VoteValue): VoteState {
  if (previous.mine === value) {
    return {
      up: value === "UP" ? Math.max(0, previous.up - 1) : previous.up,
      down: value === "DOWN" ? Math.max(0, previous.down - 1) : previous.down,
      mine: null,
    };
  }

  if (previous.mine === null) {
    return {
      up: value === "UP" ? previous.up + 1 : previous.up,
      down: value === "DOWN" ? previous.down + 1 : previous.down,
      mine: value,
    };
  }

  // Changing sides: one up, one down.
  return {
    up: value === "UP" ? previous.up + 1 : Math.max(0, previous.up - 1),
    down: value === "DOWN" ? previous.down + 1 : Math.max(0, previous.down - 1),
    mine: value,
  };
}
