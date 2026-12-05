import type { Metadata } from "next";

import { InsightsView } from "@/components/insights/insights-view";

export const metadata: Metadata = {
  title: "Insights — J*B Finder",
  description: "Career progress, response rate and application statistics.",
};

export default function Page() {
  return <InsightsView />;
}
