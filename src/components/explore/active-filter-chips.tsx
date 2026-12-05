"use client";

import { X } from "lucide-react";

import { useFilters } from "@/hooks/use-filters";
import { STIPEND_MAX } from "@/lib/taxonomy";
import {
  EXPERIENCE_LABEL,
  MODE_LABEL,
  ROLE_CATEGORY_LABEL,
  TYPE_META,
} from "@/lib/taxonomy";
import { formatInr } from "@/lib/utils";

interface Chip {
  key: string;
  label: string;
  clear: () => void;
}

export function ActiveFilterChips() {
  const { filters, setFilters, toggleValue, activeCount, reset } = useFilters();

  if (activeCount === 0) return null;

  const chips: Chip[] = [];

  if (filters.q.trim())
    chips.push({
      key: "q",
      label: `"${filters.q}"`,
      clear: () => setFilters({ q: "" }),
    });

  if (filters.company.trim())
    chips.push({
      key: "company",
      label: filters.company,
      clear: () => setFilters({ company: "" }),
    });

  if (filters.location.trim())
    chips.push({
      key: "loc",
      label: filters.location,
      clear: () => setFilters({ location: "" }),
    });

  filters.types.forEach((t) =>
    chips.push({
      key: `type-${t}`,
      label: TYPE_META[t].label,
      clear: () => toggleValue("types", t),
    }),
  );

  filters.modes.forEach((m) =>
    chips.push({
      key: `mode-${m}`,
      label: MODE_LABEL[m],
      clear: () => toggleValue("modes", m),
    }),
  );

  filters.roleCategories.forEach((c) =>
    chips.push({
      key: `cat-${c}`,
      label: ROLE_CATEGORY_LABEL[c],
      clear: () => toggleValue("roleCategories", c),
    }),
  );

  filters.skills.forEach((s) =>
    chips.push({
      key: `skill-${s}`,
      label: s,
      clear: () => toggleValue("skills", s),
    }),
  );

  filters.experience.forEach((e) =>
    chips.push({
      key: `exp-${e}`,
      label: EXPERIENCE_LABEL[e],
      clear: () => toggleValue("experience", e),
    }),
  );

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

  if (filters.minStipend > 0 || filters.maxStipend < STIPEND_MAX)
    chips.push({
      key: "stipend",
      label: `${formatInr(filters.minStipend)}–${formatInr(filters.maxStipend)}`,
      clear: () => setFilters({ minStipend: 0, maxStipend: STIPEND_MAX }),
    });

  if (filters.deadlineWithin !== null)
    chips.push({
      key: "closing",
      label: `Closing in ${filters.deadlineWithin}d`,
      clear: () => setFilters({ deadlineWithin: null }),
    });

  if (filters.postedWithin !== null)
    chips.push({
      key: "posted",
      label: `Posted within ${filters.postedWithin}d`,
      clear: () => setFilters({ postedWithin: null }),
    });

  if (filters.noExperienceOnly)
    chips.push({
      key: "noexp",
      label: "No experience required",
      clear: () => setFilters({ noExperienceOnly: false }),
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
