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
import type { Facets } from "@/lib/api";
import { toDbEnum } from "@/lib/enums";
import {
  SCOPE_HINT,
  SCOPE_LABEL,
  SELECTABLE_SCOPES,
} from "@/lib/explore-filters";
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

/**
 * The Explore filter rail.
 *
 * Vocabularies that the database constrains (companies, locations, source
 * platforms) come from the server's facets, so the panel only ever offers
 * values that actually exist. The fixed taxonomies (types, degrees, batches)
 * stay local, and a count is shown beside an option only when the server
 * supplied one — an option with no count is not labelled "0".
 */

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

/** A pill-style toggle used by the tag-like groups. */
function Pill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-md border px-2 py-1 text-[11.5px] transition-colors",
        active
          ? "border-brand/50 bg-brand/20 text-foreground"
          : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

export function FilterPanel({
  facets,
  onDone,
}: {
  facets?: Facets;
  onDone?: () => void;
}) {
  const { filters, setFilters, toggleValue, activeCount, reset } = useFilters();

  // Memoised so the fallback `[]` does not create a new array each render and
  // invalidate every callback that closes over it.
  const companies = React.useMemo(() => facets?.companies ?? [], [facets]);
  const locations = React.useMemo(() => facets?.locations ?? [], [facets]);
  const sources = React.useMemo(() => facets?.sources ?? [], [facets]);

  /** India first, then by volume. */
  const countries = React.useMemo(() => {
    const all = facets?.countries ?? [];
    const india = all.filter((c) => c.value === "India");
    const rest = all.filter((c) => c.value !== "India");
    return [...india, ...rest];
  }, [facets]);

  // The slider needs concrete numbers; the filter itself stays nullable so
  // "no floor set" and "a floor of ₹0" remain different things.
  const minStipend = filters.minStipend ?? 0;
  const maxStipend = filters.maxStipend ?? STIPEND_MAX;

  const [stipend, setStipend] = React.useState<[number, number]>([
    minStipend,
    maxStipend,
  ]);

  // Keep the slider in step with external resets.
  useResetOnChange(`${minStipend}-${maxStipend}`, () =>
    setStipend([minStipend, maxStipend]),
  );

  const setQ = React.useCallback((q: string) => setFilters({ q }), [setFilters]);
  const setLocation = React.useCallback(
    (location: string) => setFilters({ location }),
    [setFilters],
  );

  /** A company name typed into the datalist is resolved back to its slug. */
  const companyName =
    companies.find((c) => c.slug === filters.company)?.name ?? filters.company;

  const setCompany = React.useCallback(
    (name: string) => {
      const match = companies.find(
        (c) => c.name.toLowerCase() === name.trim().toLowerCase(),
      );
      setFilters({ company: match?.slug ?? name.trim() });
    },
    [companies, setFilters],
  );

  const commitStipend = React.useCallback(
    (v: number[]) => {
      // Sliding back to an end of the range clears that bound rather than
      // pinning it, so an undisclosed-stipend listing is not excluded by a
      // bound the user never meant to set.
      setFilters({
        minStipend: v[0] <= 0 ? null : v[0],
        maxStipend: v[1] >= STIPEND_MAX ? null : v[1],
      });
    },
    [setFilters],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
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
                value={companyName}
                onCommit={setCompany}
                placeholder="Any company"
                listId="company-options"
                options={companies.map((c) => c.name)}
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

        {/*
          Location scope, first among the structural filters: this is an
          India-first product, and "can I actually apply from here" is the
          question that decides whether the rest of the list is worth
          reading. Native radios so arrow keys, screen readers and the
          label-click target all work without being re-implemented.
        */}
        <Group
          title="Location scope"
          count={filters.scopes.length}
          defaultOpen
        >
          <div className="space-y-1">
            {SELECTABLE_SCOPES.map((s) => {
              const checked = filters.scopes.includes(s);
              const found = facets?.scopes?.find((f) => f.value === s)?.count;
              return (
                <label
                  key={s}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-foreground/[0.03]"
                >
                  <input
                    type="checkbox"
                    value={s}
                    checked={checked}
                    onChange={() =>
                      setFilters({
                        scopes: checked
                          ? filters.scopes.filter((v) => v !== s)
                          : [...filters.scopes, s],
                      })
                    }
                    className="mt-[3px] size-3.5 shrink-0 accent-brand"
                  />
                  <span className="min-w-0">
                    <span className="flex items-baseline gap-1.5 text-[12.5px] text-foreground">
                      {SCOPE_LABEL[s]}
                      {found !== undefined && (
                        <span className="text-[10.5px] text-muted-2">
                          {found}
                        </span>
                      )}
                    </span>
                    <span className="block text-[11.5px] leading-snug text-muted-2">
                      {SCOPE_HINT[s]}
                    </span>
                  </span>
                </label>
              );
            })}

            {/*
              "All locations" is not a fourth box but the absence of the
              other three, so it is a button that clears them rather than a
              checkbox that could be ticked alongside its own opposites.
              Kept visible because an empty selection is genuinely broader
              than ticking all three — see SELECTABLE_SCOPES — and a reader
              who has narrowed the list needs an obvious way back.
            */}
            <button
              type="button"
              onClick={() => setFilters({ scopes: [] })}
              aria-pressed={filters.scopes.length === 0}
              disabled={filters.scopes.length === 0}
              className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-foreground/[0.03] disabled:cursor-default disabled:hover:bg-transparent"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "mt-[3px] size-3.5 shrink-0 rounded-[3px] border",
                  filters.scopes.length === 0
                    ? "border-brand bg-brand"
                    : "border-line-strong",
                )}
              />
              <span className="min-w-0">
                <span className="block text-[12.5px] text-foreground">
                  {SCOPE_LABEL.all}
                </span>
                <span className="block text-[11.5px] leading-snug text-muted-2">
                  {SCOPE_HINT.all}
                </span>
              </span>
            </button>
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-muted-2">
            Tick more than one to widen the search. A role being remote is not
            evidence that the employer hires from India, so “Remote — open to
            India” matches only listings that say India themselves. It
            undercounts on purpose.
          </p>
        </Group>

        <Group title="Opportunity type" count={filters.types.length} defaultOpen>
          {TYPES.map((t) => {
            const value = toDbEnum(t.type);
            const count = facets?.types.find((f) => f.value === value)?.count;
            return (
              <CheckboxRow
                key={t.type}
                checked={filters.types.includes(value)}
                onCheckedChange={() => toggleValue("types", value)}
                label={t.label}
                hint={count !== undefined ? String(count) : undefined}
              />
            );
          })}
        </Group>

        {/*
          Country, above work mode because this is an India-first product
          and "where in the world" is the question most users answer first.
          India is pinned to the top when present rather than left to sort
          by count, where it would sit below the US.
        */}
        <Group title="Country" count={filters.countries.length} defaultOpen>
          {countries.length === 0 ? (
            <p className="text-[12px] text-muted-2">
              No country has been resolved yet.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {countries.slice(0, 14).map((c) => (
                <Pill
                  key={c.value}
                  active={filters.countries.includes(c.value)}
                  onClick={() => toggleValue("countries", c.value)}
                >
                  {c.value}
                  <span className="ml-1 text-[10.5px] text-muted-2">
                    {c.count}
                  </span>
                </Pill>
              ))}
            </div>
          )}
          <p className="mt-2 text-[11.5px] leading-relaxed text-muted-2">
            Listings whose country the employer did not state are excluded by
            this filter rather than assumed.
          </p>
        </Group>

        <Group title="Work mode" count={filters.modes.length} defaultOpen>
          {MODES.map((m) => {
            const value = toDbEnum(m.value);
            const count = facets?.modes.find((f) => f.value === value)?.count;
            return (
              <CheckboxRow
                key={m.value}
                checked={filters.modes.includes(value)}
                onCheckedChange={() => toggleValue("modes", value)}
                label={m.label}
                hint={count !== undefined ? String(count) : undefined}
              />
            );
          })}
          <p className="mt-2 text-[11.5px] text-muted-2">
            Listings that never stated a work mode are excluded by this filter
            rather than assumed.
          </p>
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
            onValueCommit={commitStipend}
            aria-label="Stipend range"
          />
          <p className="mt-2 text-[11.5px] text-muted-2">
            Setting a range hides listings whose compensation the employer did
            not disclose — undisclosed is not ₹0.
          </p>

          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-line bg-foreground/[0.02] p-2.5">
            <span className="text-[12.5px] text-muted">
              Disclosed pay only
            </span>
            <Switch
              checked={filters.paidOnly}
              onCheckedChange={(v) => setFilters({ paidOnly: v })}
              aria-label="Only show listings with disclosed compensation"
            />
          </div>
        </Group>

        <Group title="Role category" count={filters.roleCategories.length}>
          {ROLE_CATEGORIES.map((r) => {
            const value = toDbEnum(r.value);
            return (
              <CheckboxRow
                key={r.value}
                checked={filters.roleCategories.includes(value)}
                onCheckedChange={() => toggleValue("roleCategories", value)}
                label={r.label}
              />
            );
          })}
        </Group>

        <Group title="Skills" count={filters.skills.length}>
          <p className="mb-2 text-[11.5px] text-muted-2">
            Matches only skills the employer stated. Skills we inferred from a
            description never satisfy this filter.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {SKILLS.map((s) => (
              <Pill
                key={s}
                active={filters.skills.includes(s)}
                onClick={() => toggleValue("skills", s)}
              >
                {s}
              </Pill>
            ))}
          </div>
        </Group>

        <Group title="Experience" count={filters.experienceLevels.length}>
          {EXPERIENCE_LEVELS.map((e) => {
            const value = toDbEnum(e.value);
            const count = facets?.experienceLevels.find(
              (f) => f.value === value,
            )?.count;
            return (
              <CheckboxRow
                key={e.value}
                checked={filters.experienceLevels.includes(value)}
                onCheckedChange={() => toggleValue("experienceLevels", value)}
                label={e.label}
                hint={count !== undefined ? `${e.hint} · ${count}` : e.hint}
              />
            );
          })}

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
          <p className="mb-2 text-[11.5px] text-muted-2">
            Only listings that stated a batch are matched.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {GRAD_BATCHES.map((b) => (
              <Pill
                key={b}
                active={filters.batches.includes(b)}
                onClick={() => toggleValue("batches", b)}
              >
                {b}
              </Pill>
            ))}
          </div>
        </Group>

        <Group
          title="Degree & branch"
          count={filters.degrees.length + filters.branches.length}
        >
          <Label className="mb-1.5 text-muted-2">Degree</Label>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {DEGREES.map((d) => (
              <Pill
                key={d}
                active={filters.degrees.includes(d)}
                onClick={() => toggleValue("degrees", d)}
              >
                {d}
              </Pill>
            ))}
          </div>

          <Label className="mb-1.5 text-muted-2">Branch</Label>
          <div className="flex flex-wrap gap-1.5">
            {BRANCHES.map((b) => (
              <Pill
                key={b}
                active={filters.branches.includes(b)}
                onClick={() => toggleValue("branches", b)}
              >
                {b}
              </Pill>
            ))}
          </div>
        </Group>

        <Group title="Deadline">
          <div className="flex flex-wrap gap-1.5">
            {DEADLINE_WINDOWS.map((w) => {
              const active = filters.closingWithinDays === w.value;
              return (
                <Pill
                  key={w.value}
                  active={active}
                  onClick={() =>
                    setFilters({ closingWithinDays: active ? null : w.value })
                  }
                >
                  Within {w.label}
                </Pill>
              );
            })}
          </div>
          <p className="mt-2 text-[11.5px] text-muted-2">
            Most listings carry no stated deadline; those are excluded here.
          </p>
        </Group>

        <Group title="Recently posted">
          <div className="flex flex-wrap gap-1.5">
            {FRESHNESS_WINDOWS.map((w) => {
              const active = filters.postedWithinDays === w.value;
              return (
                <Pill
                  key={w.value}
                  active={active}
                  onClick={() =>
                    setFilters({ postedWithinDays: active ? null : w.value })
                  }
                >
                  {w.label}
                </Pill>
              );
            })}
          </div>
        </Group>

        <Group title="Source platform" count={filters.sources.length}>
          {sources.length === 0 ? (
            <p className="text-[12px] text-muted-2">
              No sources have produced listings yet.
            </p>
          ) : (
            sources.map((s) => (
              <CheckboxRow
                key={s.value}
                checked={filters.sources.includes(s.value)}
                onCheckedChange={() => toggleValue("sources", s.value)}
                label={s.value}
                hint={String(s.count)}
              />
            ))
          )}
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
