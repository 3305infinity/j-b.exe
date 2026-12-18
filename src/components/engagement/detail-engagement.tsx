"use client";

import * as React from "react";

import { EngagementStats } from "@/components/engagement/engagement-stats";
import { VoteButtons, type VoteValue } from "@/components/engagement/vote-buttons";

/**
 * The engagement strip on an opportunity's own page.
 *
 * Fetched on the client rather than rendered from the server page, for one
 * reason: the detail page is cached and these numbers change constantly, so
 * baking them into the cached HTML would show a stale count that only
 * refreshes when the page is revalidated.
 *
 * Nothing renders until the counts arrive, so a reader never sees a zero
 * that is really "not loaded yet" — a fabricated-looking zero is worse than
 * a moment of absence.
 */

interface Summary {
  up: number;
  down: number;
  views: number;
  applyClicks: number;
  confirmedApplications: number;
  mine: VoteValue | null;
}

export function DetailEngagement({ opportunityId }: { opportunityId: string }) {
  const [data, setData] = React.useState<Summary | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    fetch(`/api/opportunities/${opportunityId}/vote`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: Summary) => {
        if (!cancelled) setData(d);
      })
      .catch(() => {
        // Engagement is supplementary. Its absence must not imply the
        // listing itself failed to load.
      });
    return () => {
      cancelled = true;
    };
  }, [opportunityId]);

  if (!data) return null;

  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
      <EngagementStats
        engagement={{
          views: data.views,
          applyClicks: data.applyClicks,
          confirmedApplications: data.confirmedApplications,
        }}
        /* Room here to show clicks and to explain what they are. */
        showClicks
      />
      <VoteButtons
        opportunityId={opportunityId}
        initial={{ up: data.up, down: data.down, mine: data.mine }}
        size="md"
      />
    </div>
  );
}
