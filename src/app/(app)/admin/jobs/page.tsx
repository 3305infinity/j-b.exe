import type { Metadata } from "next";

import { AdminJobsView } from "@/components/admin/jobs-view";

export const metadata: Metadata = {
  title: "Listings — J*B Finder admin",
  description: "Add, edit, publish and retire opportunities by hand.",
  // Not that an unauthenticated crawler can reach it — the layout redirects
  // before this renders — but a signed-in admin's browser should not be
  // handing the URL to a search engine toolbar either.
  robots: { index: false, follow: false },
};

export default function AdminJobsPage() {
  return <AdminJobsView />;
}
