"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { ArrowLeft, EyeOff, Undo2 } from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, Skeleton } from "@/components/ui/surface";
import { useMyOpportunities } from "@/hooks/use-my-opportunities";

/**
 * Listings the user said no to.
 *
 * Its own page rather than a bucket in the main list, because "not
 * interested" has to actually remove something from view to mean anything.
 * It stays reversible and visible here: a hidden decision you cannot find
 * again is a decision you cannot change.
 */

interface DismissedItem {
  id: string;
  slug: string;
  title: string;
  company: string;
  reason: string | null;
  dismissedAt: string;
}

async function loadDismissed(): Promise<{ items: DismissedItem[] }> {
  const response = await fetch("/api/me/opportunities", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "list-dismissed" }),
  });
  if (!response.ok) throw new Error("Could not load hidden listings.");
  return response.json() as Promise<{ items: DismissedItem[] }>;
}

export function DismissedView() {
  const { data, isLoading, mutate } = useSWR("dismissed", loadDismissed, {
    revalidateOnFocus: false,
  });
  const { act } = useMyOpportunities();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);

  const items = data?.items ?? [];

  async function restore(item: DismissedItem) {
    setBusy(item.id);
    try {
      await act(item.id, "undismiss");
      await mutate();
      toast("Restored", `${item.title} is back in your list.`);
    } catch (e) {
      toast(
        "Could not restore",
        e instanceof Error ? e.message : "Please try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <Link
        href="/my-opportunities"
        className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" />
        My opportunities
      </Link>

      <PageHeader
        title="Hidden"
        icon={EyeOff}
        description="Listings you marked as not interesting. They are kept out of your list and your alerts until you restore them."
      />

      {isLoading && (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 rounded-xl" />
          ))}
        </div>
      )}

      {!isLoading && items.length === 0 && (
        <EmptyState
          icon={EyeOff}
          title="Nothing hidden"
          description="Anything you mark as not interesting will be listed here, and can be restored."
        />
      )}

      <ul className="space-y-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3"
          >
            <div className="min-w-0">
              <Link
                href={`/opportunities/${item.slug}`}
                className="text-[14px] font-medium text-foreground hover:underline"
              >
                {item.title}
              </Link>
              <p className="text-[13px] text-muted">
                {item.company}
                {item.reason ? ` — ${item.reason}` : ""}
              </p>
            </div>

            <Button
              variant="ghost"
              size="sm"
              disabled={busy === item.id}
              onClick={() => void restore(item)}
            >
              <Undo2 className="size-3.5" />
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
