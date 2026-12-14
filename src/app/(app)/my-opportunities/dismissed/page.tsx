import type { Metadata } from "next";

import { DismissedView } from "@/components/my/dismissed-view";

export const metadata: Metadata = {
  title: "Hidden opportunities — J*B Finder",
  description: "Listings you said you were not interested in. Reversible.",
};

export default function Page() {
  return <DismissedView />;
}
