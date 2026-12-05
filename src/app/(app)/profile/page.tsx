import type { Metadata } from "next";

import { ProfileView } from "@/components/profile/profile-view";

export const metadata: Metadata = {
  title: "Profile — Noddy",
  description: "Your details, skills and opportunity preferences.",
};

export default function Page() {
  return <ProfileView />;
}
