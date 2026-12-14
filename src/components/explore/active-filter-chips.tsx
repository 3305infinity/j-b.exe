"use client";

import { X } from "lucide-react";

import { useFilters } from "@/hooks/use-filters";
import type { Facets } from "@/lib/api";
import { SCOPE_LABEL, type LocationScope } from "@/lib/explore-filters";
import {
  toExperienceKey,
  toModeKey,
  toRoleCategoryKey,
  toTypeKey,
} from "@/lib/enums";
import {
  EXPERIENCE_LABEL,
  MODE_LABEL,
  ROLE_CATEGORY_LABEL,
  TYPE_META,
} from "@/lib/taxonomy";
import { formatInr } from "@/lib/utils";

/**
 * One removable chip per active filter.
 *
 * Labels are looked up from the taxonomy, falling back to the raw value if
 * the catalog ever returns something the UI does not know about — showing an
 * unfamiliar value is better than silently dropping a filter the user can
 * then neither see nor clear.
 */

interface Chip {
  key: string;
  label: string;
  clear: () => void;
}

export function ActiveFilterChips({ facets }: { facets?: Facets }) {
  const { filters, setFilters, toggleValue, activeCount, reset } = useFilters();

  if (activeCount === 0) return null;

  const chips: Chip[] = [];

  if (filters.q.trim())
    chips.push({
      key: "q",
      label: `"${filters.q}"`,
      clear: () => setFilters({ q: "" }),
    });

  if (filters.company.trim()) {
    const name =
      facets?.companies.find((c) => c.slug === filters.company)?.name ??
      filters.company;
    chips.push({
      key: "company",
      label: name,
      clear: () => setFilters({ company: "" }),
    });
  }

  if (filters.location.trim())
    chips.push({
      key: "loc",
      label: filters.location,
      clear: () => setFilters({ location: "" }),
    });

  filters.types.forEach((t) => {
    const meta = TYPE_META[toTypeKey(t)];
    chips.push({
      key: `type-${t}`,
      label: meta?.label ?? t,
      clear: () => toggleValue("types", t),
    });
  });

  filters.modes.forEach((m) => {
    const key = toModeKey(m);
    chips.push({
      key: `mode-${m}`,
      label: key ? MODE_LABEL[key] : m,
      clear: () => toggleValue("modes", m),
    });
  });

  filters.roleCategories.forEach((c) => {
    const key = toRoleCategoryKey(c);
    chips.push({
      key: `cat-${c}`,
      label: key ? ROLE_CATEGORY_LABEL[key] : c,
      clear: () => toggleValue("roleCategories", c),
    });
  });

  /*
   * One chip per selected scope, each clearing only itself. Clearing the
   * last one returns to "all locations", which is the absence of a
   * restriction rather than a fourth choice.
   */
  filters.scopes.forEach((s) =>
    chips.push({
      key: `scope:${s}`,
      label: SCOPE_LABEL[s as LocationScope] ?? s,
      clear: () =>
        setFilters({ scopes: filters.scopes.filter((v) => v !== s) }),
    }),
  );

  filters.countries.forEach((c) =>
    chips.push({
      key: `country-${c}`,
      label: c,
      clear: () => toggleValue("countries", c),
    }),
  );

  filters.skills.forEach((s) =>
    chips.push({
      key: `skill-${s}`,
      label: s,
      clear: () => toggleValue("skills", s),
    }),
  );

  filters.experienceLevels.forEach((e) => {
    const key = toExperienceKey(e);
    chips.push({
      key: `exp-${e}`,
      label: key ? EXPERIENCE_LABEL[key] : e,
      clear: () => toggleValue("experienceLevels", e),
    });
  });

  filters.batches.forEach((b) =>
    chips.push({
      key: `batch-${b}`,
      label: `${b} batch`,
      clear: () => toggleValue("batches", b),
    }),
  );

  filters.degrees.forEach((d) =>
    chips.push({
      key: `degree-${d}`,
      label: d,
      clear: () => toggleValue("degrees", d),
    }),
  );

  filters.branches.forEach((b) =>
    chips.push({
      key: `branch-${b}`,
      label: b,
      clear: () => toggleValue("branches", b),
    }),
  );

  filters.sources.forEach((s) =>
    chips.push({
      key: `source-${s}`,
      label: `via ${s}`,
      clear: () => toggleValue("sources", s),
    }),
  );

  // Each bound is its own chip, because they are independently clearable.
  if (filters.minStipend !== null)
    chips.push({
      key: "min-stipend",
      label: `${formatInr(filters.minStipend)}+ /month`,
      clear: () => setFilters({ minStipend: null }),
    });

  if (filters.maxStipend !== null)
    chips.push({
      key: "max-stipend",
      label: `up to ${formatInr(filters.maxStipend)} /month`,
      clear: () => setFilters({ maxStipend: null }),
    });

  if (filters.closingWithinDays !== null)
    chips.push({
      key: "closing",
      label: `Closing in ${filters.closingWithinDays}d`,
      clear: () => setFilters({ closingWithinDays: null }),
    });

  if (filters.postedWithinDays !== null)
    chips.push({
      key: "posted",
      label: `Posted within ${filters.postedWithinDays}d`,
      clear: () => setFilters({ postedWithinDays: null }),
    });

  if (filters.noExperienceOnly)
    chips.push({
      key: "noexp",
      label: "No experience required",
      clear: () => setFilters({ noExperienceOnly: false }),
    });

  if (filters.paidOnly)
    chips.push({
      key: "paid",
      label: "Disclosed pay only",
      clear: () => setFilters({ paidOnly: false }),
    });

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          onClick={chip.clear}
          className="group inline-flex items-center gap-1.5 rounded-full border border-brand/35 bg-brand/15 px-2.5 py-1 text-[12px] text-foreground transition-colors hover:border-brand/60"
        >
          {chip.label}
          <X className="size-3 text-muted-2 transition-colors group-hover:text-foreground" />
        </button>
      ))}

      <button
        type="button"
        onClick={reset}
        className="ml-1 text-[12px] text-muted-2 underline-offset-4 transition-colors hover:text-foreground hover:underline"
      >
        Clear all
      </button>
    </div>
  );
}
