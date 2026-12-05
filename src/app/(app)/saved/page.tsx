import type { Metadata } from "next";

import { SavedView } from "@/components/saved/saved-view";

export const metadata: Metadata = {
  title: "Saved — J*B Finder",
  description: "Your shortlisted opportunities with deadlines attached.",
};

export default function Page() {
  return <SavedView />;
}
