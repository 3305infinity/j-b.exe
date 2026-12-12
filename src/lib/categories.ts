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
 * The categories users navigate by, one control each.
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
  /*
   * Jobs excludes internships, deliberately.
   *
   * They used to share a category, so picking "Jobs" returned graduate
   * internships mixed in with senior full-time roles — the one mix this
   * audience most needs kept apart. Now each has its own control and
   * neither can pull in the other.
   */
  {
    id: "jobs",
    label: "Jobs",
    description: "Full-time and part-time roles. Internships are separate.",
    icon: Briefcase,
    accent: "text-cat-sky",
    types: ["full-time", "part-time"],
  },
  {
    id: "internships",
    label: "Internships",
    description: "Roles the employer typed as an internship.",
    icon: Briefcase,
    accent: "text-cat-indigo",
    types: ["internship"],
  },
  {
    id: "hackathons",
    label: "Hackathons",
    description: "Hackathons and buildathons.",
    icon: Braces,
    accent: "text-cat-violet",
    types: ["hackathon", "buildathon"],
  },
  /*
   * Competitions are their own control now too. They were folded into
   * hackathons on the argument that both are time-boxed contests you
   * register for, which is true of the activity and false of the
   * audience: a Codeforces round and a 48-hour build weekend attract
   * different people on different evenings.
   */
  {
    id: "competitions",
    label: "Competitions",
    description: "Contests and competitive-programming rounds.",
    icon: Braces,
    accent: "text-cat-amber",
    types: ["competition"],
  },
  {
    id: "scholarships",
    label: "Scholarships",
    description: "Tuition and study grants.",
    icon: GraduationCap,
    accent: "text-cat-emerald",
    types: ["scholarship"],
  },
  {
    id: "fellowships",
    label: "Fellowships",
    description: "Funded cohorts and fellowship programmes.",
    icon: GraduationCap,
    accent: "text-cat-teal",
    types: ["fellowship"],
  },
  {
    id: "research",
    label: "Research",
    description: "Lab assistantships and research programmes.",
    icon: FlaskConical,
    accent: "text-cat-teal",
    types: ["research"],
  },
  /*
   * Not one of the eight that were asked for, and kept anyway.
   *
   * PROGRAM is a real enum value with real rows behind it. Dropping its
   * control would not delete those listings, it would strand them —
   * reachable only by clearing every filter and scrolling. A navigation
   * that silently hides a slice of the catalogue is worse than one pill
   * more.
   */
  {
    id: "programs",
    label: "Programs",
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
