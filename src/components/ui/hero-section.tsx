"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { ArrowRight, Clock, Play, Sparkles } from "lucide-react";

import { useSearch } from "@/components/providers/search-provider";
import { Button } from "@/components/ui/button";
import { OrgMark } from "@/components/ui/opportunity-card";
import { SearchBar } from "@/components/ui/search-bar";
import { describeDeadline, fetcher, type JobsResponse } from "@/lib/api";
import { toTypeKey } from "@/lib/enums";
import { TYPE_META, TYPES } from "@/lib/taxonomy";
import { FEATURED_TYPES } from "@/lib/site";
import { cn } from "@/lib/utils";

/** Anchor points for the drifting cards, keyed to the four hero samples. */
const CARD_POSITIONS = [
  { className: "left-[1%] top-[16%]", depth: 26, tilt: "-5deg", delay: "0s" },
  { className: "left-[5%] top-[62%]", depth: 44, tilt: "4deg", delay: "1.4s" },
  { className: "right-[1%] top-[14%]", depth: 34, tilt: "5deg", delay: "0.7s" },
  { className: "right-[4%] top-[64%]", depth: 20, tilt: "-4deg", delay: "2.1s" },
];

/**
 * What is actually in the catalog, counted now.
 *
 * Renders nothing until the API answers — an unreachable endpoint means no
 * claim, not a cached or guessed one, on the first sentence anybody reads
 * about how complete this thing is.
 */
function CatalogNote() {
  const { data } = useSWR<{
    totalListings: number;
    sources: { status: string }[];
  }>("/api/sources", fetcher, { revalidateOnFocus: false });

  if (!data) return null;

  const live = data.sources.filter((s) => s.status === "live").length;

  return (
    <p className="mt-7 text-center text-[12.5px] text-muted-2">
      {data.totalListings.toLocaleString("en-IN")} open listings from {live}{" "}
      live {live === 1 ? "source" : "sources"}.{" "}
      <Link
        href="/sources"
        className="underline underline-offset-4 transition-colors hover:text-foreground"
      >
        See every source
      </Link>
      .
    </p>
  );
}

function FloatingCards() {
  const layerRef = React.useRef<HTMLDivElement>(null);

  /*
   * Real listings only. An empty catalog means no cards, not invented ones —
   * decorative "sample" jobs in a hero would be indistinguishable from stock.
   *
   * Scoped to India, because this is the first thing anyone sees and it is
   * the clearest statement the product makes about what it is for. Unscoped,
   * these four cards were four roles in China from a single employer: the
   * catalog's newest listings, faithfully shown, and a completely wrong
   * first impression. India has 700-odd open listings, so this always
   * fills.
   */
  const { data } = useSWR<JobsResponse>(
    "/api/opportunities?limit=4&sort=recent&scope=india",
    fetcher,
    { revalidateOnFocus: false },
  );
  const cards = data?.items ?? [];

  // Pointer parallax, eased toward the cursor. Written to CSS custom
  // properties so React never re-renders during the animation.
  React.useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;

    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (media.matches) return;

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let frame = 0;

    const onPointerMove = (e: PointerEvent) => {
      targetX = e.clientX / window.innerWidth - 0.5;
      targetY = e.clientY / window.innerHeight - 0.5;
    };

    const loop = () => {
      currentX += (targetX - currentX) * 0.06;
      currentY += (targetY - currentY) * 0.06;
      layer.style.setProperty("--px", currentX.toFixed(4));
      layer.style.setProperty("--py", currentY.toFixed(4));
      frame = requestAnimationFrame(loop);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    frame = requestAnimationFrame(loop);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      cancelAnimationFrame(frame);
    };
  }, []);

  if (cards.length === 0) return null;

  return (
    <div
      ref={layerRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[1] hidden xl:block [--px:0] [--py:0]"
    >
      {cards.map((o, i) => {
        const pos = CARD_POSITIONS[i];
        if (!pos) return null;
        const meta = TYPE_META[toTypeKey(o.type)];
        const Icon = meta?.icon;
        const deadline = describeDeadline(o.deadline);

        return (
          <div
            key={o.id}
            className={cn("absolute w-[246px]", pos.className)}
            style={{
              transform: `translate3d(calc(var(--px) * ${pos.depth}px), calc(var(--py) * ${pos.depth}px), 0)`,
            }}
          >
            <div
              className="animate-float rounded-2xl border border-line-strong bg-surface/70 p-3.5 shadow-[0_28px_70px_-30px_rgb(0_0_0/0.8)] backdrop-blur-md"
              style={{
                animationDelay: pos.delay,
                rotate: pos.tilt,
              }}
            >
              <div className="flex items-center gap-2.5">
                <OrgMark mark={o.companyMark} className="size-8 text-[11px]" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12.5px] font-semibold text-foreground">
                    {o.title}
                  </p>
                  <p className="truncate text-[11px] text-muted">{o.company}</p>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-brand/30 bg-brand/15 px-2 py-0.5 text-[10.5px] font-medium text-brand-sky">
                  {Icon && <Icon className="size-2.5" />}
                  {meta?.label ?? o.type}
                </span>
                {deadline && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 text-[10.5px]",
                      deadline.urgent ? "text-warn" : "text-muted-2",
                    )}
                  >
                    <Clock className="size-2.5" />
                    {deadline.label}
                  </span>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function HeroSection() {
  const { kind, setKind, goToResults } = useSearch();

  return (
    <section className="relative isolate overflow-hidden pb-24 pt-28 sm:pt-32">
      {/* Ambient background */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[-300px] -z-10 h-[760px] w-[min(1000px,120vw)] -translate-x-1/2 animate-orb-spin rounded-full bg-[conic-gradient(from_0deg,var(--brand-sky),var(--brand-soft),var(--brand-violet),var(--brand-sky))] opacity-[var(--glow-opacity)] blur-[150px]"
      />
      <div
        aria-hidden="true"
        className="bg-grid mask-fade-b pointer-events-none absolute inset-0 -z-10"
      />

      <FloatingCards />

      <div className="relative z-[2] mx-auto max-w-[1180px] px-5">
        <div className="mx-auto max-w-[840px] text-center">
          <span className="animate-rise-1 inline-flex items-center gap-2 rounded-full border border-line-strong bg-foreground/[0.04] px-3.5 py-1.5 text-[13px] text-muted backdrop-blur">
            <Sparkles className="size-3.5 text-brand-sky" />
            {TYPES.length} kinds of opportunity, one feed
          </span>

          {/*
            Same words, same drawn underline, same drifting cards — the
            typeface is what changed. A bold geometric sans at 76px is the
            house style of every generated landing page; a display serif
            with a real italic is the single thing that makes a headline
            look set rather than defaulted. Weight stays 400: Instrument
            Serif has no bold, and a synthesised one would undo it.
          */}
          <h1 className="animate-rise-2 mt-7 font-display text-[clamp(44px,6.8vw,88px)] font-normal leading-[1.03] tracking-[-0.025em] text-foreground">
            Your next opportunity
            <br className="hidden sm:block" /> is out there.{" "}
            <span className="relative inline-block">
              <span className="text-gradient-brand italic">
                Let&apos;s find it.
              </span>
              <svg
                viewBox="0 0 520 22"
                preserveAspectRatio="none"
                aria-hidden="true"
                className="absolute -bottom-2 left-[-1%] h-[18px] w-[102%] overflow-visible"
              >
                <defs>
                  <linearGradient id="hero-underline" x1="0" x2="1">
                    <stop stopColor="var(--brand-sky)" />
                    <stop offset=".55" stopColor="var(--brand-soft)" />
                    <stop offset="1" stopColor="var(--brand-violet)" />
                  </linearGradient>
                </defs>
                <path
                  pathLength="1"
                  d="M6 14C120 4 300 3 514 12"
                  className="animate-underline-draw fill-none stroke-[5] [stroke-dasharray:1] [stroke-dashoffset:1] [stroke-linecap:round] [stroke:url(#hero-underline)]"
                />
              </svg>
            </span>
          </h1>

          <p className="animate-rise-3 mx-auto mt-8 max-w-[640px] text-[17px] leading-[1.6] text-muted sm:text-[19px]">
            Jobs, internships, hackathons and competitions — discover
            opportunities, apply, and keep your entire career journey organized
            in one place.
          </p>
        </div>

        {/* Search */}
        <div className="animate-rise-4 mx-auto mt-10 max-w-[700px]">
          <SearchBar />

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <span className="hidden text-[13px] text-muted-2 sm:inline">
              Popular:
            </span>
            {FEATURED_TYPES.map((k) => {
              const category = TYPE_META[k];
              const Icon = category.icon;
              const active = kind === k;

              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(active ? null : k)}
                  aria-pressed={active}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-[background-color,border-color,color,transform] active:scale-95",
                    active
                      ? "border-brand/50 bg-brand/20 text-foreground"
                      : "border-line-strong bg-foreground/[0.03] text-muted hover:border-brand/40 hover:text-foreground",
                  )}
                >
                  <Icon className="size-3.5" />
                  {category.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Calls to action */}
        <div className="animate-rise-4 mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row sm:gap-4">
          <Button
            size="lg"
            className="group w-full sm:w-auto"
            onClick={() => goToResults()}
          >
            <span
              aria-hidden="true"
              className="absolute inset-y-0 -left-[60%] w-[40%] -skew-x-[20deg] animate-button-sweep bg-gradient-to-r from-transparent via-white/45 to-transparent"
            />
            <span className="relative">Explore Opportunities</span>
            <ArrowRight className="relative transition-transform group-hover:translate-x-1" />
          </Button>

          <Button
            size="lg"
            variant="secondary"
            className="w-full sm:w-auto"
            onClick={() =>
              document
                .getElementById("how-it-works")
                ?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
          >
            <Play className="fill-current text-warn" />
            See How It Works
          </Button>
        </div>

        {/*
          This line used to read "no sources are connected yet, so the
          catalog is currently empty" — hardcoded, and false: the page was
          rendering thousands of real listings directly underneath it. It
          now states what is actually in the database, counted at request
          time, and links to the page that breaks it down. Nothing here is
          written unless the API answered.
        */}
        <CatalogNote />
      </div>
    </section>
  );
}
