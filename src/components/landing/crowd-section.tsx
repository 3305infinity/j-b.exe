"use client";

import Link from "next/link";
import useSWR from "swr";
import { Search } from "lucide-react";

import { CrowdCanvas } from "@/components/ui/crowd-canvas";
import { fetcher } from "@/lib/api";

/**
 * The crowd.
 *
 * A job board is people — a few thousand walking past each other, most of
 * whom will never see most of the listings. That is the whole argument for
 * this product, and it is better made by a crowd than by another panel of
 * feature bullets.
 *
 * The figures are Open Peeps (CC0), animated on a canvas; see
 * `@/components/ui/crowd-canvas`.
 *
 * The numbers over the top are counted from the database when the page
 * loads. There is no fallback copy: if the count cannot be read, the stat
 * is simply absent. A figure on a landing page is the easiest thing in a
 * product to round up, and rounding it up here would undo the point of
 * the page that lists every source.
 */

interface CoverageResponse {
  totalListings: number;
  sources: { status: string; listings: number }[];
}

function Stat({
  value,
  label,
  note,
}: {
  value: string;
  label: string;
  note?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="font-display text-[clamp(34px,4.6vw,56px)] leading-none text-foreground">
        {value}
      </p>
      <p className="mt-2 text-[13px] font-medium text-foreground">{label}</p>
      {note && (
        <p className="mt-1 text-[12px] leading-relaxed text-muted-2">{note}</p>
      )}
    </div>
  );
}

export function CrowdSection() {
  const { data } = useSWR<CoverageResponse>(
    "/api/sources",
    () => fetcher<CoverageResponse>("/api/sources"),
    { revalidateOnFocus: false },
  );

  const live = data?.sources.filter((s) => s.status === "live") ?? [];
  const blocked =
    data?.sources.filter((s) => s.status === "awaiting-authorization") ?? [];

  return (
    <section className="relative overflow-hidden border-t border-line">
      <div className="relative mx-auto max-w-[1180px] px-5 pb-0 pt-20 sm:pt-24">
        <div className="max-w-[760px]">
          {/* Same pill as the hero. */}
          <span className="inline-flex items-center gap-2 rounded-full border border-line-strong bg-foreground/[0.04] px-3.5 py-1.5 text-[13px] text-muted">
            <Search className="size-3.5 text-brand-sky" />
            The actual problem
          </span>

          <h2 className="mt-3 font-display text-[clamp(32px,4.6vw,58px)] leading-[1.04] tracking-[-0.02em] text-foreground">
            The opportunity you wanted was posted.
            <br />
            <em className="text-gradient-brand italic">You just never saw it.</em>
          </h2>

          <p className="mt-5 max-w-[620px] text-[15.5px] leading-relaxed text-muted">
            It went up on a careers page you had no reason to check, stayed
            open for nine days, and closed. Nobody hid it from you. It was
            simply somewhere else.
          </p>
        </div>

        {/*
          Real counts, or nothing. `live.length` is the number of sources
          with listings in the database right now — not the number of
          connectors written, and not the number of logos we could print.
        */}
        {data && (
          <dl className="mt-14 grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-4">
            <Stat
              value={data.totalListings.toLocaleString("en-IN")}
              label="Open listings"
              note="Counted when you loaded this page."
            />
            <Stat
              value={String(live.length)}
              label="Live sources"
              note="Producing listings now, not just connected."
            />
            <Stat
              value={String(blocked.length)}
              label="Awaiting authorization"
              note="Real sources we will not touch without permission."
            />
            <Stat
              value="₹0"
              label="To use all of it"
              note="No paywall on search, filters or tracking."
            />
          </dl>
        )}

        <p className="mt-10 text-[13px] text-muted-2">
          <Link
            href="/sources"
            className="underline underline-offset-4 transition-colors hover:text-foreground"
          >
            Every source, and what is blocking the rest
          </Link>
        </p>
      </div>

      <div className="h-20" />
    </section>
  );
}

/**
 * The crowd, as the floor of the page.
 *
 * It used to sit in the middle of this section, and a block of people
 * walking through the centre of a page reads as a widget someone dropped
 * in. At the foot, directly above the footer, it is the ground everything
 * else has been standing on — which is both the better composition and
 * the way the original sample uses it.
 *
 * Exported separately from the section above so the page can place the
 * argument near the top and the illustration at the bottom.
 */
export function CrowdBand() {
  return (
    <div
      aria-hidden="true"
      className="relative h-[220px] w-full overflow-hidden border-t border-line sm:h-[300px]"
    >
      {/* Fades the figures up out of the page rather than parking them on
          a visible edge. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-28 bg-gradient-to-b from-background to-transparent" />
      <CrowdCanvas className="absolute bottom-0 h-full w-full opacity-[0.8] dark:opacity-[0.55] dark:invert" />
    </div>
  );
}
