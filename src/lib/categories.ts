import {
  Braces,
  Briefcase,
  FlaskConical,
  GraduationCap,
  Sparkles,
  type LucideIcon,
} from "lucide-react";

import { toDbEnum } from "@/lib/enums";
import type { OpportunityType } from "@/lib/types";

/**
 * The five categories users actually navigate by.
 *
 * This is a **presentation layer over the existing enum**, not a replacement
 * for it. `OpportunityType` in Postgres keeps all ten of its values, every
 * row keeps the type it was ingested with, and the API keeps accepting
 * `?type=HACKATHON` exactly as before. Nothing is migrated and nothing is
 * destroyed.
 *
 * What changes is only what a person is asked to choose from. Ten top-level
 * choices is a list you read; five is a list you scan. The ten remain
 * reachable as subtypes once a category is picked, and remain in the URL —
 * a category simply expands to the comma-separated type list the filter
 * layer already supports, so every existing link, saved search and bookmark
 * keeps working.
 *
 * Competitions sit under Hackathons deliberately. They are the same activity
 * to the person entering one — a time-boxed contest you register for — and
 * giving them their own top-level slot fragmented the navigation for a type
 * that is rarely browsed on its own.
 */

export interface Category {
  id: string;
  label: string;
  /** One line, shown under the heading. Describes the rule, not a pitch. */
  description: string;
  icon: LucideIcon;
  accent: string;
  /** The database enum values this category covers. */
  types: OpportunityType[];
}

export const CATEGORIES: Category[] = [
  {
    id: "jobs",
    label: "Jobs",
    description: "Internships, full-time and part-time roles.",
    icon: Briefcase,
    accent: "text-cat-sky",
    types: ["internship", "full-time", "part-time"],
  },
  {
    id: "hackathons",
    label: "Hackathons & Buildathons",
    description: "Hackathons, buildathons and coding competitions.",
    icon: Braces,
    accent: "text-cat-violet",
    types: ["hackathon", "buildathon", "competition"],
  },
  {
    id: "funding",
    label: "Scholarships & Fellowships",
    description: "Tuition grants and funded cohorts.",
    icon: GraduationCap,
    accent: "text-cat-emerald",
    types: ["scholarship", "fellowship"],
  },
  {
    id: "research",
    label: "Research",
    description: "Lab assistantships and research programmes.",
    icon: FlaskConical,
    accent: "text-cat-teal",
    types: ["research"],
  },
  {
    id: "programs",
    label: "Other Programs",
    description: "Bootcamps, training and career development programmes.",
    icon: Sparkles,
    accent: "text-cat-rose",
    types: ["program"],
  },
];

/** The database enum values a category expands to, e.g. `INTERNSHIP,FULL_TIME`. */
export function categoryTypes(category: Category): string[] {
  return category.types.map(toDbEnum);
}

export function categoryById(id: string): Category | undefined {
  return CATEGORIES.find((c) => c.id === id);
}

/** Which category a database type belongs to. */
export function categoryForType(dbType: string): Category | undefined {
  const key = dbType.toLowerCase().replace(/_/g, "-") as OpportunityType;
  return CATEGORIES.find((c) => c.types.includes(key));
}

/**
 * The category implied by a set of selected types, if any.
 *
 * Returns a category only when the selection is exactly that category's
 * types — a partial selection (say, internships alone) is a subtype filter,
 * not a category, and the UI shows it as such.
 */
export function categoryForSelection(selected: string[]): Category | undefined {
  if (selected.length === 0) return undefined;

  return CATEGORIES.find((category) => {
    const types = categoryTypes(category);
    return (
      types.length === selected.length &&
      types.every((t) => selected.includes(t))
    );
  });
}

/**
 * Every database type that belongs to the same category as the selection.
 *
 * Drives the subtype row: pick "Jobs" and you are offered internship,
 * full-time and part-time, without losing the ability to narrow further.
 */
export function subtypesForSelection(selected: string[]): Category | undefined {
  if (selected.length === 0) return undefined;

  return CATEGORIES.find((category) =>
    categoryTypes(category).some((t) => selected.includes(t)),
  );
}
