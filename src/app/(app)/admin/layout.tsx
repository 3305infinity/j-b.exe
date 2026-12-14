import { redirect } from "next/navigation";

import { getSessionUser } from "@/server/session";

/**
 * The gate on every admin page.
 *
 * A layout rather than a check inside each page, so a new route added
 * under /admin is protected by existing here rather than by its author
 * remembering. The APIs those pages call are guarded independently —
 * this is not the only lock, and it is not the one that matters most.
 *
 * Signed-out and signed-in-but-not-admin are treated differently:
 * the first can be fixed by signing in, so it goes to the login page with
 * a `next` to come back to. The second cannot, so it goes home. Neither
 * is told that /admin exists and they lack access, which is the usual
 * courtesy — there is nothing to be gained by confirming the route.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getSessionUser();

  if (!user) {
    redirect(`/login?next=${encodeURIComponent("/admin")}`);
  }

  if (user.role !== "ADMIN") {
    redirect("/");
  }

  return <>{children}</>;
}
