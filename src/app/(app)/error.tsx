"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * The app shell's error boundary.
 *
 * It says that something failed and offers a retry. It deliberately does not
 * fall back to placeholder listings: a page that quietly swaps real data for
 * invented data when a request fails is worse than one that admits the
 * failure, because the user cannot tell the difference.
 *
 * `digest` is Next's server-side error id. The message itself is withheld in
 * production by the framework, so it is shown only when present.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("App route error:", error);
  }, [error]);

  return (
    <div className="grid min-h-[60vh] place-items-center px-5">
      <div className="max-w-[460px] text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-2xl border border-rose-400/25 bg-rose-400/10">
          <AlertTriangle className="size-6 text-rose-300" />
        </span>

        <h1 className="mt-5 text-[19px] font-semibold text-foreground">
          Something broke on this page
        </h1>

        <p className="mt-2 text-[13.5px] leading-relaxed text-muted">
          The page could not finish loading. Nothing you saved or tracked has
          been lost — it lives on the server, not in this page.
        </p>

        {error.digest && (
          <p className="mt-3 font-mono text-[11.5px] text-muted-2">
            Reference: {error.digest}
          </p>
        )}

        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button onClick={reset}>
            <RotateCcw />
            Try again
          </Button>
          <Button variant="secondary" asChild>
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
