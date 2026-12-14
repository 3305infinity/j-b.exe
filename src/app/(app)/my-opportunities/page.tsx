import type { Metadata } from "next";

import { MyOpportunitiesView } from "@/components/my/my-opportunities-view";

export const metadata: Metadata = {
  title: "My opportunities — J*B Finder",
  description:
    "Everything you have saved, applied to, viewed or been matched with, in one list.",
};

export default function Page() {
  return <MyOpportunitiesView />;
}
