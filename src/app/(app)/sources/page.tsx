import type { Metadata } from "next";

import { SourceCoverageView } from "@/components/sources/coverage-view";

export const metadata: Metadata = {
  title: "Where these listings come from — J*B Finder",
  description:
    "Every source this catalog draws on, which are live, and what is blocking the ones that are not.",
};

export default function Page() {
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:px-6">
      <header className="space-y-2">
        <h1 className="text-[24px] font-semibold tracking-tight text-foreground sm:text-[28px]">
          Where these listings come from
        </h1>
        <p className="max-w-2xl text-[14px] leading-relaxed text-muted">
          A search here is only as complete as the sources behind it, so this
          page says exactly what those are — including the ones that produce
          nothing, and why.
        </p>
      </header>

      <SourceCoverageView />
    </div>
  );
}
