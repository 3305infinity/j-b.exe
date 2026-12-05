import { Suspense } from "react";
import type { Metadata } from "next";

import { ForgotPasswordForm } from "@/components/auth/password-forms";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: `Forgot password — ${SITE.name}`,
  description: "Request a link to set a new password.",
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
      <ForgotPasswordForm />
    </Suspense>
  );
}
