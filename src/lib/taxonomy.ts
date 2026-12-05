import {
  Award,
  Braces,
  Briefcase,
  Clock4,
  Code2,
  FlaskConical,
  GraduationCap,
  Hammer,
  Rocket,
  Sparkles,
  type LucideIcon,
} from "lucide-react";

import type {
  ExperienceLevel,
  OpportunityType,
  RoleCategory,
  StageMeta,
  TypeMeta,
  WorkMode,
} from "@/lib/types";

/* -------------------------------------------------------------------------- */
/*                              Opportunity types                             */
/* -------------------------------------------------------------------------- */

export const TYPES: TypeMeta[] = [
  {
    type: "internship",
    label: "Internship",
    plural: "Internships",
    description: "Summer, off-cycle and year-round placements.",
    icon: Rocket,
    accent: "text-cat-indigo",
    applyLabel: "Apply",
  },
  {
    type: "full-time",
    label: "Full-time",
    plural: "Full-time jobs",
    description: "Entry-level and early-career permanent roles.",
    icon: Briefcase,
    accent: "text-cat-sky",
    applyLabel: "Apply",
  },
  {
    type: "part-time",
    label: "Part-time",
    plural: "Part-time jobs",
    description: "Flexible and contract work you can do alongside study.",
    icon: Clock4,
    accent: "text-cat-teal",
    applyLabel: "Apply",
  },
  {
    type: "hackathon",
    label: "Hackathon",
    plural: "Hackathons",
    description: "Weekend builds with sponsored tracks and real prizes.",
    icon: Braces,
    accent: "text-cat-violet",
    applyLabel: "Register",
  },
  {
    type: "buildathon",
    label: "Buildathon",
    plural: "Buildathons",
    description: "Longer-form build sprints judged on shipped product.",
    icon: Hammer,
    accent: "text-cat-rose",
    applyLabel: "Register",
  },
  {
    type: "competition",
    label: "Competition",
    plural: "Coding competitions",
    description: "Rated contests, CTFs and algorithm championships.",
    icon: Code2,
    accent: "text-cat-amber",
    applyLabel: "Register",
  },
  {
    type: "scholarship",
    label: "Scholarship",
    plural: "Scholarships",
    description: "Tuition grants and funding that need no repayment.",
    icon: GraduationCap,
    accent: "text-cat-emerald",
    applyLabel: "Apply",
  },
  {
    type: "fellowship",
    label: "Fellowship",
    plural: "Fellowships",
    description: "Funded cohorts with mentorship and a stipend.",
    icon: Award,
    accent: "text-cat-amber",
    applyLabel: "Apply",
  },
  {
    type: "research",
    label: "Research",
    plural: "Research opportunities",
    description: "Lab assistantships and published-author programs.",
    icon: FlaskConical,
    accent: "text-cat-teal",
    applyLabel: "Apply",
  },
  {
    type: "program",
    label: "Program",
    plural: "Developer programs",
    description: "Ambassador schemes and open-source contributor cohorts.",
    icon: Sparkles,
    accent: "text-cat-rose",
    applyLabel: "Apply",
  },
];

export const TYPE_META: Record<OpportunityType, TypeMeta> = Object.fromEntries(
  TYPES.map((t) => [t.type, t]),
) as Record<OpportunityType, TypeMeta>;

export const TYPE_VALUES: OpportunityType[] = TYPES.map((t) => t.type);

/* -------------------------------------------------------------------------- */
/*                               Filter vocabularies                          */
/* -------------------------------------------------------------------------- */

export const MODES: { value: WorkMode; label: string }[] = [
  { value: "remote", label: "Remote" },
  { value: "hybrid", label: "Hybrid" },
  { value: "onsite", label: "On-site" },
];

export const MODE_LABEL: Record<WorkMode, string> = {
  remote: "Remote",
  hybrid: "Hybrid",
  onsite: "On-site",
};

export const EXPERIENCE_LEVELS: {
  value: ExperienceLevel;
  label: string;
  hint: string;
}[] = [
  { value: "none", label: "No experience", hint: "Open to first-timers" },
  { value: "entry", label: "Entry level", hint: "0–2 years" },
  { value: "mid", label: "Mid level", hint: "2–5 years" },
];

export const EXPERIENCE_LABEL: Record<ExperienceLevel, string> = {
  none: "No experience needed",
  entry: "Entry level",
  mid: "Mid level",
};

export const ROLE_CATEGORIES: { value: RoleCategory; label: string }[] = [
  { value: "engineering", label: "Engineering" },
  { value: "data", label: "Data & AI" },
  { value: "design", label: "Design" },
  { value: "product", label: "Product" },
  { value: "research", label: "Research" },
  { value: "business", label: "Business & Ops" },
];

export const ROLE_CATEGORY_LABEL: Record<RoleCategory, string> =
  Object.fromEntries(ROLE_CATEGORIES.map((r) => [r.value, r.label])) as Record<
    RoleCategory,
    string
  >;

export const GRAD_BATCHES = [2026, 2027, 2028, 2029, 2030];

export const DEGREES = [
  "B.Tech",
  "B.E.",
  "BCA",
  "B.Sc",
  "M.Tech",
  "MCA",
  "MBA",
  "PhD",
];

export const BRANCHES = [
  "CSE",
  "IT",
  "ECE",
  "EEE",
  "Mechanical",
  "Civil",
  "Data Science",
  "Any",
];

/**
 * A starting skill vocabulary for the filter UI. Once ingestion is live this
 * should be derived from the catalog instead, so it reflects real postings.
 */
export const SKILLS = [
  "React",
  "TypeScript",
  "Next.js",
  "Node.js",
  "Python",
  "Go",
  "Java",
  "C++",
  "SQL",
  "PostgreSQL",
  "AWS",
  "Docker",
  "Kubernetes",
  "Machine Learning",
  "PyTorch",
  "NLP",
  "Data Analysis",
  "Figma",
  "UI Design",
  "Product Thinking",
  "DSA",
  "Security",
  "Solidity",
  "Flutter",
  "Rust",
  "Writing",
];

/** Upper bound for the stipend range filter (INR per month). */
export const STIPEND_MAX = 200_000;

export const DEADLINE_WINDOWS = [
  { value: 3, label: "3 days" },
  { value: 7, label: "1 week" },
  { value: 14, label: "2 weeks" },
  { value: 30, label: "1 month" },
];

export const FRESHNESS_WINDOWS = [
  { value: 1, label: "Today" },
  { value: 3, label: "3 days" },
  { value: 7, label: "This week" },
  { value: 30, label: "This month" },
];

/* -------------------------------------------------------------------------- */
/*                            Application stages                              */
/* -------------------------------------------------------------------------- */

export const STAGES: StageMeta[] = [
  {
    stage: "interested",
    label: "Interested",
    dot: "bg-slate-400",
    empty: "Nothing on the radar yet.",
  },
  {
    stage: "applied",
    label: "Applied",
    dot: "bg-sky-400",
    empty: "Sent nothing yet. The void awaits.",
  },
  {
    stage: "assessment",
    label: "Assessment",
    dot: "bg-cyan-400",
    empty: "No take-homes pending. Rare and beautiful.",
  },
  {
    stage: "interview",
    label: "Interview",
    dot: "bg-violet-400",
    empty: "No interviews booked.",
  },
  {
    stage: "offer",
    label: "Offer",
    dot: "bg-emerald-400",
    empty: "Your name goes here.",
  },
  {
    stage: "rejected",
    label: "Rejected",
    dot: "bg-rose-400",
    empty: "Clean sheet. Keep it that way.",
  },
];

export const STAGE_META = Object.fromEntries(
  STAGES.map((s) => [s.stage, s]),
) as Record<StageMeta["stage"], StageMeta>;

export const STAGE_VALUES = STAGES.map((s) => s.stage);

/** Icon lookup used where only the type key is available. */
export function typeIcon(type: OpportunityType): LucideIcon {
  return TYPE_META[type].icon;
}
