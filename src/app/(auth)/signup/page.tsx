import { Suspense } from "react";
import type { Metadata } from "next";

import { SignupForm } from "@/components/auth/signup-form";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: `Create an account — ${SITE.name}`,
  description: "Save jobs, track applications and check your eligibility.",
  // Auth pages have nothing worth indexing and should never be a search result.
  robots: { index: false, follow: false },
};

/**
 * The form reads `useSearchParams`, which opts its subtree into client
 * rendering, so it needs a Suspense boundary above it.
 */
export default function Page() {
  return (
    <Suspense fallback={<div className="h-[380px] animate-pulse rounded-2xl border border-line bg-surface/60" />}>
      <SignupForm />
    </Suspense>
  );
}
