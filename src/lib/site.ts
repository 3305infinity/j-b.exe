import {
  Bookmark,
  Compass,
  Server,
  KanbanSquare,
  LayoutDashboard,
  Radar,
  Settings,
  Sparkles,
  TrendingUp,
  User,
  type LucideIcon,
} from "lucide-react";

import type { OpportunityType } from "@/lib/types";

export const SITE = {
  name: "J*B Finder",
  tagline: "Your next opportunity is out there.",
  description:
    "Jobs, internships, hackathons and competitions — discover opportunities, apply, and keep your entire career journey organized in one place.",
} as const;

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Short line used in the mobile sheet and tooltips. */
  hint: string;
}

/** Primary product navigation, shared by the sidebar and mobile nav. */
export const NAV_ITEMS: NavItem[] = [
  {
    href: "/explore",
    label: "Discover",
    icon: Compass,
    hint: "Search every opportunity",
  },
  {
    href: "/my-opportunities",
    label: "For you",
    icon: Sparkles,
    hint: "Matched, saved, applied — one list",
  },
  {
    href: "/saved",
    label: "Saved",
    icon: Bookmark,
    hint: "Your shortlist",
  },
  {
    href: "/applications",
    label: "Applications",
    icon: KanbanSquare,
    hint: "Track every stage",
  },
  {
    href: "/dashboard",
    label: "Dashboard",
    icon: LayoutDashboard,
    hint: "Today at a glance",
  },
  {
    href: "/insights",
    label: "Insights",
    icon: TrendingUp,
    hint: "Progress and stats",
  },
  {
    href: "/profile",
    label: "Profile",
    icon: User,
    hint: "Your details and preferences",
  },
];

export const SECONDARY_NAV: NavItem[] = [
  /*
   * Public, unlike /admin below it. How complete a search was is something
   * the person searching should be able to check, not only an operator.
   */
  {
    href: "/sources",
    label: "Sources",
    icon: Radar,
    hint: "Where these listings come from",
  },
  {
    href: "/admin",
    label: "Ingestion",
    icon: Server,
    hint: "Sources, coverage and sync health",
  },
  {
    href: "/settings",
    label: "Settings",
    icon: Settings,
    hint: "Account and notifications",
  },
];

/** The four types surfaced as quick chips on the landing hero. */
export const FEATURED_TYPES: OpportunityType[] = [
  "full-time",
  "internship",
  "hackathon",
  "competition",
];
