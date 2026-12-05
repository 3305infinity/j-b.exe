import type { LucideIcon } from "lucide-react";

/** The ten kinds of opportunity the platform tracks. */
export type OpportunityType =
  | "internship"
  | "full-time"
  | "part-time"
  | "hackathon"
  | "buildathon"
  | "competition"
  | "scholarship"
  | "fellowship"
  | "research"
  | "program";

export type WorkMode = "remote" | "hybrid" | "onsite";

/** Minimum experience an applicant needs. */
export type ExperienceLevel = "none" | "entry" | "mid";

export type RoleCategory =
  | "engineering"
  | "data"
  | "design"
  | "product"
  | "research"
  | "business";

/**
 * A listing as the UI consumes it.
 *
 * Fields divide into three groups:
 *  - **Required core** — every source must supply these, or the listing is
 *    rejected during normalisation.
 *  - **Optional detail** — present only when the source provides it. The
 *    detail page renders each section conditionally; nothing is invented to
 *    fill a gap.
 *  - **Derived view fields** — `deadlineInDays` / `postedDaysAgo`, computed
 *    from the ISO timestamps at the repository boundary so components never
 *    touch the clock during render.
 */
export interface Opportunity {
  /** Stable slug, derived from source + title + company. Also the URL. */
  id: string;
  title: string;
  company: string;
  /** Two-letter mark used in place of a company logo. */
  companyMark: string;
  type: OpportunityType;
  roleCategory: RoleCategory;

  location: string;
  mode: WorkMode;

  /**
   * Monthly compensation normalised to INR so the range filter can compare
   * across listings. `null` means unknown, or prize/grant-based rather than
   * salaried — those drop out once a minimum stipend is set.
   */
  stipendMin: number | null;
  stipendMax: number | null;
  /** Compensation exactly as the source stated it. */
  stipendLabel: string;

  skills: string[];

  /** ISO timestamp from the source, kept for provenance. */
  deadline?: string;
  postedAt?: string;
  /** Days until the deadline. Derived; `null` when the source gave no date. */
  deadlineInDays: number;
  /** Days since posting. Derived. */
  postedDaysAgo: number;

  /** Which site this was aggregated from. */
  source: string;
  /** Link to the original posting. Required for anything scraped. */
  sourceUrl?: string;

  experienceLevel: ExperienceLevel;
  /** Eligible graduation years. Empty means unspecified. */
  gradBatches: number[];
  /** Eligible degrees, or ["Any"]. */
  degrees: string[];
  /** Eligible branches, or ["Any"]. */
  branches: string[];

  applicants?: number;
  trending?: boolean;
  featured?: boolean;

  /** The source's own description. May be empty. */
  summary: string;

  /* Optional detail — rendered only when the source supplied it. */
  highlights?: string[];
  responsibilities?: string[];
  requirements?: string[];
  perks?: string[];
  process?: string[];
  aboutCompany?: string;
  teamSize?: string;
}

export interface TypeMeta {
  type: OpportunityType;
  label: string;
  /** Plural form for headings and counts. */
  plural: string;
  description: string;
  icon: LucideIcon;
  /** Tailwind text colour token for the type's accent. */
  accent: string;
  /** Verb for the primary action, e.g. "Apply" or "Register". */
  applyLabel: string;
}

/* -------------------------------------------------------------------------- */
/*                            Application tracking                            */
/* -------------------------------------------------------------------------- */

export type ApplicationStage =
  | "interested"
  | "applied"
  | "assessment"
  | "interview"
  | "offer"
  | "rejected";

export interface Application {
  id: string;
  /** References `Opportunity.id`. */
  opportunityId: string;
  stage: ApplicationStage;
  /** Free-text note the user can edit. */
  note: string;
  /** ISO timestamp of the last stage change. */
  updatedAt: string;
}

export interface StageMeta {
  stage: ApplicationStage;
  label: string;
  /** Tailwind background token for the column's dot. */
  dot: string;
  /** Short line shown when the column is empty. */
  empty: string;
}

/* -------------------------------------------------------------------------- */
/*                              Profile & settings                            */
/* -------------------------------------------------------------------------- */

export interface Profile {
  name: string;
  headline: string;
  email: string;
  location: string;
  gradYear: number | null;
  degree: string;
  branch: string;
  college: string;
  skills: string[];
  bio: string;
  links: { label: string; url: string }[];
  preferredTypes: OpportunityType[];
  preferredModes: WorkMode[];
  minStipend: number;
}

export interface NotificationSettings {
  deadlineReminders: boolean;
  weeklyWrapped: boolean;
  newMatches: boolean;
  applicationUpdates: boolean;
  productNews: boolean;
}

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  /** ISO timestamp. */
  createdAt: string;
  kind: "deadline" | "match" | "update" | "streak";
  /** Optional in-app destination. */
  href?: string;
}
