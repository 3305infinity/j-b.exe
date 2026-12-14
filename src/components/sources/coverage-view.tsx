"use client";

import useSWR from "swr";
import { ExternalLink } from "lucide-react";

import { fetcher } from "@/lib/api";
import {
  COVERAGE_LABEL,
  COVERAGE_MEANING,
  COVERAGE_ORDER,
  type CoverageStatus,
} from "@/lib/sources/coverage";
import { cn } from "@/lib/utils";

/**
 * Source coverage, in public.
 *
 * Written to be read by someone deciding whether to trust a search here.
 * The temptation in this part of a product is a logo wall: name LinkedIn,
 * Naukri and Internshala as "sources" and let the reader assume their
 * search covered them. This page does the opposite — it names every source
 * including the ones that produce nothing, says which state each is in,
 * and prints the blocking reason verbatim.
 *
 * Every figure comes from the API, which counts rows at request time. There
 * is no fallback copy for an unreachable API: showing stale or invented
 * counts on the page whose whole purpose is honesty would be the worst
 * possible failure mode, so it says the check could not run.
 */

interface SourceReport {
  id: string;
  label: string;
  status: CoverageStatus;
  group: string;
  listings: number;
  boards: number;
  lastSuccessfulSyncAt: string | null;
  accessRequirement: string | null;
  complianceNote: string;
  docsUrl?: string;
  /** Why this source is not live, and what would change that. */
  blocker: {
    reason: string;
    implemented: boolean;
    nextAction: string;
    alternativeRoute: string | null;
    checkedOn: string;
    requiredEnv: string[];
    /** Names only. The API never sends a credential's value. */
    missingEnv: string[];
  } | null;
}

interface CoverageResponse {
  generatedAt: string;
  totalListings: number;
  sources: SourceReport[];
}

const TONE: Record<CoverageStatus, string> = {
  live: "border-emerald-400/30 bg-emerald-400/10 text-ok",
  partial: "border-amber-400/30 bg-amber-400/10 text-warn",
  discovery: "border-brand/35 bg-brand/15 text-brand-sky",
  /*
    Configuration is the one state on this page a reader can act on
    themselves, so it gets a colour rather than the grey the other
    blocked states share.
  */
  "configuration-required": "border-sky-400/30 bg-sky-400/10 text-brand-sky",
  "partnership-required": "border-line bg-foreground/[0.05] text-muted",
  blocked: "border-line bg-foreground/[0.05] text-muted",
  "not-implemented": "border-line bg-foreground/[0.03] text-muted-2",
};

function when(iso: string | null): string {
  if (!iso) return "never";
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days} days ago`;
}

function Row({ source }: { source: SourceReport }) {
  return (
    <li className="rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-[14px] font-semibold text-foreground">
          {source.label}
        </h3>

        {/*
          The count is the claim. A source is described as live because
          these listings exist, not the other way round.
        */}
        {source.status === "live" || source.listings > 0 ? (
          <p className="text-[12.5px] text-muted">
            {source.listings.toLocaleString("en-IN")} listings
            {source.boards > 0 && ` · ${source.boards} boards`}
            {` · synced ${when(source.lastSuccessfulSyncAt)}`}
          </p>
        ) : (
          <p className="text-[12.5px] text-muted-2">No listings in the catalog</p>
        )}
      </div>

      {/*
        The blocking reason, verbatim. Paraphrasing it here would be the
        place a "coming soon" quietly replaced "their terms prohibit this".
      */}
      {source.accessRequirement && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted-2">
          {source.accessRequirement}
        </p>
      )}

      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted-2">
        {source.complianceNote}
      </p>

      {/*
        What would actually change this source's state.

        A reader of this page — and the person operating the deployment —
        wants to know two different things: whether the code exists, and
        what the next move is. Those used to be buried in one paragraph of
        prose, so "needs a free API key" and "needs a commercial licence"
        read identically.

        Only the *names* of missing variables appear. The API sends no
        values, and a name is what an operator needs to go and set one.
      */}
      {source.blocker && source.status !== "live" && (
        <div className="mt-3 space-y-1.5 rounded-lg border border-line bg-foreground/[0.02] p-3">
          <p className="text-[11.5px] leading-relaxed text-muted">
            {source.blocker.reason}
          </p>

          <p className="text-[11.5px] text-muted-2">
            <span className="text-foreground">
              {source.blocker.implemented
                ? "Connector written"
                : "No connector yet"}
            </span>
            {source.blocker.missingEnv.length > 0 && (
              <>
                {" · needs "}
                <code className="font-mono text-[11px] text-foreground">
                  {source.blocker.missingEnv.join(", ")}
                </code>
              </>
            )}
            {` · access checked ${source.blocker.checkedOn}`}
          </p>

          <p className="text-[11.5px] leading-relaxed text-muted-2">
            <span className="text-foreground">Next: </span>
            {source.blocker.nextAction}
          </p>

          {source.blocker.alternativeRoute && (
            <p className="text-[11.5px] leading-relaxed text-muted-2">
              <span className="text-foreground">Meanwhile: </span>
              {source.blocker.alternativeRoute}
            </p>
          )}
        </div>
      )}

      {source.docsUrl && (
        <a
          href={source.docsUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="mt-2 inline-flex items-center gap-1 text-[12px] text-muted transition-colors hover:text-foreground"
        >
          Source documentation
          <ExternalLink className="size-3" />
        </a>
      )}
    </li>
  );
}

export function SourceCoverageView() {
  const { data, isLoading, error } = useSWR<CoverageResponse>(
    "/api/sources",
    () => fetcher<CoverageResponse>("/api/sources"),
    { revalidateOnFocus: false },
  );

  if (isLoading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="h-24 animate-pulse rounded-xl bg-foreground/[0.04]"
          />
        ))}
      </div>
    );
  }

  if (error || !data) {
    return (
      <p className="rounded-xl border border-line bg-surface p-4 text-[13px] text-muted">
        Source coverage could not be read just now. Rather than show you
        numbers from an earlier check, this page shows none — the counts are
        the point of it.
      </p>
    );
  }

  const grouped = COVERAGE_ORDER.map((status) => ({
    status,
    sources: data.sources.filter((s) => s.status === status),
  })).filter((g) => g.sources.length > 0);

  const live = data.sources.filter((s) => s.status === "live");

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-line bg-surface p-5">
        <p className="text-[14px] leading-relaxed text-muted">
          {data.totalListings.toLocaleString("en-IN")} open listings, from{" "}
          {live.length} of {data.sources.length} sources that are live right
          now. Every number on this page is counted from the database when
          you load it.
        </p>
        <p className="mt-2 text-[12.5px] leading-relaxed text-muted-2">
          Sources are only called live when their listings are in the catalog
          — never because a connector exists for them. Sources that need a
          partner agreement or whose terms prohibit automated access are
          listed too, with the reason, rather than left off to make the list
          look longer.
        </p>
      </section>

      {grouped.map((group) => (
        <section key={group.status} className="space-y-3">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-foreground">
              <span
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium",
                  TONE[group.status],
                )}
              >
                {COVERAGE_LABEL[group.status]}
              </span>
              <span className="text-[13px] font-normal text-muted-2">
                {group.sources.length}
              </span>
            </h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted-2">
              {COVERAGE_MEANING[group.status]}
            </p>
          </div>

          <ul className="grid gap-2.5 sm:grid-cols-2">
            {group.sources.map((source) => (
              <Row key={source.id} source={source} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
