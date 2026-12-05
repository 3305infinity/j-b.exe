import type { Metadata } from "next";

import { AdminView } from "@/components/admin/admin-view";

export const metadata: Metadata = {
  title: "Ingestion engine — J*B Finder",
  description: "Source registry, coverage, sync history and company discovery.",
};

export default function AdminPage() {
  return <AdminView />;
}
