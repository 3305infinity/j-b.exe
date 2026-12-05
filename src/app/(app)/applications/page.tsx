import type { Metadata } from "next";

import { ApplicationsBoard } from "@/components/applications/board";

export const metadata: Metadata = {
  title: "Applications — J*B Finder",
  description: "Track every application from interested through to offer.",
};

export default function Page() {
  return <ApplicationsBoard />;
}
