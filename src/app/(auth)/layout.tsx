import Link from "next/link";

import { SITE } from "@/lib/site";

/**
 * Chrome for the signed-out auth pages.
 *
 * Shares the product's ambient background and type scale, so signing in does
 * not feel like leaving the app for a form.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="relative isolate grid min-h-dvh place-items-center overflow-hidden px-5 py-14">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[-340px] -z-10 h-[680px] w-[min(900px,120vw)] -translate-x-1/2 animate-orb-spin rounded-full bg-[conic-gradient(from_0deg,var(--brand-sky),var(--brand-soft),var(--brand-violet),var(--brand-sky))] opacity-[var(--glow-opacity)] blur-[150px]"
      />
      <div
        aria-hidden="true"
        className="bg-grid mask-fade-b pointer-events-none absolute inset-0 -z-10"
      />

      <div className="w-full max-w-[420px]">
        <Link
          href="/"
          className="mx-auto mb-7 flex w-fit items-center gap-2 font-semibold tracking-tight text-foreground"
        >
          <span className="grid size-8 place-items-center rounded-lg bg-gradient-to-br from-brand-sky to-brand-violet text-[13px] font-bold text-white">
            J
          </span>
          <span className="text-[17px]">{SITE.name}</span>
        </Link>

        {children}
      </div>
    </div>
  );
}
