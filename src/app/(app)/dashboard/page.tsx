import type { Metadata } from "next";

import { DashboardView } from "@/components/dashboard/dashboard-view";

export const metadata: Metadata = {
  title: "Dashboard — J*B Finder",
  description: "Deadlines, pipeline, streak and today's quests at a glance.",
};

export default function Page() {
  return <DashboardView />;
}
