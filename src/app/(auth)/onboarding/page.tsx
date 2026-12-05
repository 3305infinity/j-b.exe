import { Suspense } from "react";
import { redirect } from "next/navigation";
import type { Metadata } from "next";

import { Onboarding } from "@/components/auth/onboarding";
import { SITE } from "@/lib/site";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Set up your profile — ${SITE.name}`,
  robots: { index: false, follow: false },
};

/**
 * Onboarding is offered, never enforced.
 *
 * It runs once after sign-up and can be skipped at any step. Nothing in the
 * product is gated on finishing it — the only thing an empty profile costs
 * is a real eligibility answer, and the flow says so rather than blocking
 * the way to the catalog.
 */
export default async function OnboardingPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=/onboarding");

  return (
    <Suspense
      fallback={
        <div className="h-[520px] animate-pulse rounded-2xl border border-line bg-surface/60" />
      }
    >
      <Onboarding initialName={user.name} />
    </Suspense>
  );
}
