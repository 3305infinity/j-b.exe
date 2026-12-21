"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";

import { CrowdCanvas } from "@/components/ui/crowd-canvas";
import { fetcher } from "@/lib/api";
import { cn } from "@/lib/utils";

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
  const { data, error, isLoading } = useSWR<CoverageResponse>(
    "/api/sources",
    () => fetcher<CoverageResponse>("/api/sources"),
    { revalidateOnFocus: false },
  );

  const live = data?.sources.filter((s) => s.status === "live") ?? [];
  const blocked =
    data?.sources.filter((s) => s.status === "awaiting-authorization") ?? [];

  return (
    <section className="relative overflow-hidden">
      <div className="relative mx-auto max-w-[1180px] px-5 pb-0 pt-14 sm:pt-16">
        <div className="max-w-[760px]">
          <h2 className="font-display text-[clamp(32px,4.6vw,58px)] leading-[1.04] tracking-[-0.02em] text-foreground">
            The opportunity you wanted was posted.
            <br />
            You just never saw it.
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
        {/*
          These four numbers are counted in the database on request, which
          on a cold connection is not instant. Until then the row used to
          render nothing at all — the section simply ended early, which
          reads as a layout bug rather than as data on its way. Skeletons
          hold the exact shape the numbers will occupy, so nothing moves
          when they land.
        */}
        {isLoading && (
          <div
            aria-hidden="true"
            className="mt-14 grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-4"
          >
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="min-w-0 animate-pulse">
                <div className="h-[clamp(34px,4.6vw,56px)] w-24 rounded-lg bg-foreground/[0.07]" />
                <div className="mt-3 h-3 w-28 rounded bg-foreground/[0.05]" />
                <div className="mt-2 h-2.5 w-36 rounded bg-foreground/[0.04]" />
              </div>
            ))}
          </div>
        )}
        {isLoading && (
          <p role="status" className="sr-only">
            Counting listings and sources.
          </p>
        )}

        {/*
          No numbers rather than guessed ones. The rest of the section —
          the argument and the link to the full source list — still
          stands, so the page does not lose its point when the count is
          unavailable.
        */}
        {error && (
          <p className="mt-14 text-[13px] text-muted-2">
            Couldn&apos;t read the live counts just now.{" "}
            <Link
              href="/sources"
              className="underline underline-offset-4 transition-colors hover:text-foreground"
            >
              The source list
            </Link>{" "}
            has them per source.
          </p>
        )}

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

      <div className="h-12" />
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
  /**
   * `null` while the sprite sheet is still coming down, `true` once the
   * first frame is painted, `false` if it could not be loaded.
   *
   * The sheet is ~370KB and the band is the last thing on the page, so on
   * a slow connection it is a tall empty rectangle for a while — which
   * looks like something broke, not like something arriving. The three
   * states are kept apart deliberately: a failed image gets no message at
   * all, because a permanent "loading" line is worse than a quiet gap.
   */
  const [ready, setReady] = React.useState<boolean | null>(null);

  return (
    <div
      aria-hidden="true"
      className="relative h-[240px] w-full overflow-hidden sm:h-[340px]"
    >
      {ready === null && (
        <div className="absolute inset-0 grid place-items-end justify-center pb-10">
          <p className="animate-pulse text-[12.5px] text-muted-2">
            Bringing in the crowd…
          </p>
        </div>
      )}

      {/*
        The figures fade out towards the top so the crowd rises out of the
        page instead of being parked on a hard edge.

        This is a mask on the canvas, not a background-coloured gradient
        laid over it. An opaque overlay would also erase the page's grid
        for the height of the fade, which puts a visible blank stripe
        across the band — the thing the fade was there to avoid.
      */}
      <CrowdCanvas
        onReady={setReady}
        /*
          Tighter than the 72 the canvas defaults to, which left long
          empty stretches of pavement between clusters — a few people
          out for a walk rather than a crowd. The count is derived from
          the canvas width, so this is a density, not a number: it holds
          on a phone and on a wide monitor alike. Not lower than this;
          the figures already overlap, and closing the gaps completely
          turns the band into a single black mass instead of people.
        */
        spacing={46}
        className={cn(
          "mask-rise absolute bottom-0 h-full w-full transition-opacity duration-700",
          // Faded in rather than snapped in, so the crowd arrives instead
          // of appearing between two frames.
          //
          // The figures are black line art, so dark mode inverts them to
          // white. The old 0.55 then sat them halfway between white and
          // the page and turned the whole crowd grey and muddy — a
          // washed-out smear rather than people. Inverted white art needs
          // to be nearly opaque to read as line work at all; the top
          // fade is handled by `mask-rise`, which is where it belongs,
          // instead of by flattening every figure.
          ready === true ? "opacity-[0.8] dark:opacity-[0.92]" : "opacity-0",
          "dark:invert",
        )}
      />
    </div>
  );
}
