import type { Metadata } from "next";

import { SavedView } from "@/components/saved/saved-view";

export const metadata: Metadata = {
  title: "Saved — Noddy",
  description: "Your shortlisted opportunities with deadlines attached.",
};

export default function Page() {
  return <SavedView />;
}
