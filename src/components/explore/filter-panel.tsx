"use client";

import * as React from "react";
import { ChevronDown, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CheckboxRow, Switch } from "@/components/ui/checkbox";
import { Input, Label } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import {
  useDebouncedField,
  useResetOnChange,
} from "@/hooks/use-debounced-field";
import { useFilters } from "@/hooks/use-filters";
import { getCompanies, getLocations, getSources } from "@/lib/repository";
import {
  BRANCHES,
  DEADLINE_WINDOWS,
  DEGREES,
  EXPERIENCE_LEVELS,
  FRESHNESS_WINDOWS,
  GRAD_BATCHES,
  MODES,
  ROLE_CATEGORIES,
  SKILLS,
  STIPEND_MAX,
  TYPES,
} from "@/lib/taxonomy";
import { cn, formatInr } from "@/lib/utils";

/** Collapsible filter group. */
function Group({
  title,
  count,
  defaultOpen = false,
  children,
}: {
  title: string;
  count?: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(defaultOpen);

  return (
    <div className="border-b border-line py-3 last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
          {title}
          {count !== undefined && count > 0 && (
            <span className="rounded-md bg-brand/20 px-1.5 py-0.5 text-[10.5px] font-bold text-brand-sky">
              {count}
            </span>
          )}
        </span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-2 transition-transform",
            open && "rotate-180",
          )}
        />
      </button>

      {open && <div className="mt-3">{children}</div>}
    </div>
  );
}

/** Text input that only writes to the URL once typing settles. */
function DebouncedInput({
  value,
  onCommit,
  placeholder,
  listId,
  options,
}: {
  value: string;
  onCommit: (next: string) => void;
  placeholder: string;
  listId?: string;
  options?: string[];
}) {
  // Pulls in external changes (chip removal, reset) without fighting typing.
  const [local, setLocal] = useDebouncedField(value, onCommit, 350);

  return (
    <>
      <Input
        value={local}
        onChange={(e) => setLocal(e.target.value)}
        placeholder={placeholder}
        list={listId}
      />
      {listId && options && (
        <datalist id={listId}>
          {options.map((o) => (
            <option key={o} value={o} />
          ))}
        </datalist>
      )}
    </>
  );
}

export function FilterPanel({ onDone }: { onDone?: () => void }) {
  const { filters, setFilters, toggleValue, activeCount, reset } = useFilters();

  // Derived from the live catalog, so these fill in once ingestion runs.
  const companies = getCompanies();
  const locations = getLocations();
  const sources = getSources();

  const [stipend, setStipend] = React.useState<[number, number]>([
    filters.minStipend,
    filters.maxStipend,
  ]);

  // Keep the slider in step with external resets.
  useResetOnChange(`${filters.minStipend}-${filters.maxStipend}`, () =>
    setStipend([filters.minStipend, filters.maxStipend]),
  );

  const setQ = React.useCallback(
    (q: string) => setFilters({ q }),
    [setFilters],
  );
  const setCompany = React.useCallback(
    (company: string) => setFilters({ company }),
    [setFilters],
  );
  const setLocation = React.useCallback(
    (location: string) => setFilters({ location }),
    [setFilters],
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 pb-3">
        <h2 className="text-[14px] font-semibold text-foreground">
          Filters
          {activeCount > 0 && (
            <span className="ml-2 rounded-md bg-brand/20 px-1.5 py-0.5 text-[11px] font-bold text-brand-sky">
              {activeCount}
            </span>
          )}
        </h2>
        {activeCount > 0 && (
          <button
            type="button"
            onClick={reset}
            className="flex items-center gap-1.5 text-[12.5px] text-muted transition-colors hover:text-foreground"
          >
            <RotateCcw className="size-3.5" />
            Clear
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <Group title="Keywords" defaultOpen>
          <div className="space-y-2.5">
            <div>
              <Label className="mb-1.5">Job title or keyword</Label>
              <DebouncedInput
                value={filters.q}
                onCommit={setQ}
                placeholder="e.g. frontend, ML, Rust"
              />
            </div>
            <div>
              <Label className="mb-1.5">Company</Label>
              <DebouncedInput
                value={filters.company}
                onCommit={setCompany}
                placeholder="Any company"
                listId="company-options"
                options={companies}
              />
            </div>
            <div>
              <Label className="mb-1.5">Location</Label>
              <DebouncedInput
                value={filters.location}
                onCommit={setLocation}
                placeholder="Any location"
                listId="location-options"
                options={locations}
              />
            </div>
          </div>
        </Group>

        <Group title="Opportunity type" count={filters.types.length} defaultOpen>
          {TYPES.map((t) => (
            <CheckboxRow
              key={t.type}
              checked={filters.types.includes(t.type)}
              onCheckedChange={() => toggleValue("types", t.type)}
              label={t.label}
            />
          ))}
        </Group>

        <Group title="Work mode" count={filters.modes.length} defaultOpen>
          {MODES.map((m) => (
            <CheckboxRow
              key={m.value}
              checked={filters.modes.includes(m.value)}
              onCheckedChange={() => toggleValue("modes", m.value)}
              label={m.label}
            />
          ))}
        </Group>

        <Group title="Stipend / salary">
          <p className="mb-2 text-[12.5px] text-muted">
            {formatInr(stipend[0])} – {formatInr(stipend[1])}
            {stipend[1] >= STIPEND_MAX && "+"}{" "}
            <span className="text-muted-2">per month</span>
          </p>
          <Slider
            min={0}
            max={STIPEND_MAX}
            step={5000}
            value={stipend}
            onValueChange={(v) => setStipend([v[0], v[1]])}
            onValueCommit={(v) =>
              setFilters({ minStipend: v[0], maxStipend: v[1] })
            }
            aria-label="Stipend range"
          />
          <p className="mt-2 text-[11.5px] text-muted-2">
            Prize-based listings drop out once a minimum is set.
          </p>
        </Group>

        <Group title="Role category" count={filters.roleCategories.length}>
          {ROLE_CATEGORIES.map((r) => (
            <CheckboxRow
              key={r.value}
              checked={filters.roleCategories.includes(r.value)}
              onCheckedChange={() => toggleValue("roleCategories", r.value)}
              label={r.label}
            />
          ))}
        </Group>

        <Group title="Skills" count={filters.skills.length}>
          <div className="flex flex-wrap gap-1.5">
            {SKILLS.map((s) => {
              const active = filters.skills.includes(s);
              return (
                <button
                  key={s}
                  type="button"
                  onClick={() => toggleValue("skills", s)}
                  aria-pressed={active}
                  className={cn(
                    "rounded-md border px-2 py-1 text-[11.5px] transition-colors",
                    active
                      ? "border-brand/50 bg-brand/20 text-foreground"
                      : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                  )}
                >
                  {s}
                </button>
              );
            })}
          </div>
        </Group>

        <Group title="Experience" count={filters.experience.length}>
          {EXPERIENCE_LEVELS.map((e) => (
            <CheckboxRow
              key={e.value}
              checked={filters.experience.includes(e.value)}
              onCheckedChange={() => toggleValue("experience", e.value)}
              label={e.label}
              hint={e.hint}
            />
          ))}

          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-line bg-foreground/[0.02] p-2.5">
            <span className="text-[12.5px] text-muted">
              No experience required only
            </span>
            <Switch
              checked={filters.noExperienceOnly}
              onCheckedChange={(v) => setFilters({ noExperienceOnly: v })}
              aria-label="Only show roles requiring no experience"
            />
          </div>
        </Group>

        <Group title="Graduation batch" count={filters.batches.length}>
          <div className="flex flex-wrap gap-1.5">
            {GRAD_BATCHES.map((b) => {
              const active = filters.batches.includes(b);
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => toggleValue("batches", b)}
                  aria-pressed={active}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-[12px] transition-colors",
                    active
                      ? "border-brand/50 bg-brand/20 text-foreground"
                      : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                  )}
                >
                  {b}
                </button>
              );
            })}
          </div>
        </Group>

        <Group
          title="Degree & branch"
          count={filters.degrees.length + filters.branches.length}
        >
          <Label className="mb-1.5 text-muted-2">Degree</Label>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {DEGREES.map((d) => {
              const active = filters.degrees.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => toggleValue("degrees", d)}
                  aria-pressed={active}
                  className={cn(
                    "rounded-md border px-2 py-1 text-[11.5px] transition-colors",
                    active
                      ? "border-brand/50 bg-brand/20 text-foreground"
                      : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                  )}
                >
                  {d}
                </button>
              );
            })}
          </div>

          <Label className="mb-1.5 text-muted-2">Branch</Label>
          <div className="flex flex-wrap gap-1.5">
            {BRANCHES.map((b) => {
              const active = filters.branches.includes(b);
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => toggleValue("branches", b)}
                  aria-pressed={active}
                  className={cn(
                    "rounded-md border px-2 py-1 text-[11.5px] transition-colors",
                    active
                      ? "border-brand/50 bg-brand/20 text-foreground"
                      : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                  )}
                >
                  {b}
                </button>
              );
            })}
          </div>
        </Group>

        <Group title="Deadline">
          <div className="flex flex-wrap gap-1.5">
            {DEADLINE_WINDOWS.map((w) => {
              const active = filters.deadlineWithin === w.value;
              return (
                <button
                  key={w.value}
                  type="button"
                  onClick={() =>
                    setFilters({ deadlineWithin: active ? null : w.value })
                  }
                  aria-pressed={active}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-[12px] transition-colors",
                    active
                      ? "border-brand/50 bg-brand/20 text-foreground"
                      : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                  )}
                >
                  Within {w.label}
                </button>
              );
            })}
          </div>
        </Group>

        <Group title="Recently posted">
          <div className="flex flex-wrap gap-1.5">
            {FRESHNESS_WINDOWS.map((w) => {
              const active = filters.postedWithin === w.value;
              return (
                <button
                  key={w.value}
                  type="button"
                  onClick={() =>
                    setFilters({ postedWithin: active ? null : w.value })
                  }
                  aria-pressed={active}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-[12px] transition-colors",
                    active
                      ? "border-brand/50 bg-brand/20 text-foreground"
                      : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
                  )}
                >
                  {w.label}
                </button>
              );
            })}
          </div>
        </Group>

        <Group title="Source platform" count={filters.sources.length}>
          {sources.length === 0 && (
            <p className="text-[12px] text-muted-2">
              No sources connected yet.
            </p>
          )}
          {sources.map((s) => (
            <CheckboxRow
              key={s}
              checked={filters.sources.includes(s)}
              onCheckedChange={() => toggleValue("sources", s)}
              label={s}
            />
          ))}
        </Group>
      </div>

      {onDone && (
        <div className="border-t border-line pt-3">
          <Button className="w-full" onClick={onDone}>
            Show results
          </Button>
        </div>
      )}
    </div>
  );
}
