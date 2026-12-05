import type { Metadata } from "next";

import { SettingsView } from "@/components/settings/settings-view";

export const metadata: Metadata = {
  title: "Settings — Noddy",
  description: "Appearance, notifications and locally stored data.",
};

export default function Page() {
  return <SettingsView />;
}
