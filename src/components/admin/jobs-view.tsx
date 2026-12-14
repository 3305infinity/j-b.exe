"use client";

import * as React from "react";
import useSWR from "swr";
import {
  Archive,
  ClipboardList,
  EyeOff,
  Loader2,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
} from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import {
  EMPTY_FORM,
  OpportunityForm,
  type FormValues,
} from "@/components/admin/opportunity-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, EmptyState, PageHeader, Skeleton, StatTile } from "@/components/ui/surface";
import { TYPE_LABELS } from "@/lib/admin-fields";
import { cn } from "@/lib/utils";

/**
 * The listing manager.
 *
 * Only admin-authored listings are editable here. The twelve thousand
 * ingested ones are deliberately out of reach: editing one would be undone
 * by the next sync, so offering the button would be offering a lie.
 *
 * Archive is the default way to take something down, and delete is kept
 * behind a confirm and only works on rows we own — the API refuses the
 * rest, for the same reason.
 */

interface AdminRow {
  id: string;
  slug: string;
  title: string;
  type: string;
  location: string | null;
  city: string | null;
  country: string | null;
  mode: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryRaw: string | null;
  skills: string[];
  deadline: string | null;
  postedAt: string | null;
  roleCategory: string;
  experienceLevel: string;
  gradBatches: number[];
  degrees: string[];
  branches: string[];
  descriptionText: string | null;
  applicationUrl: string;
  publication: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  publishedAt: string | null;
  adminManaged: boolean;
  lifecycle: string;
  updatedAt: string;
  company: {
    name: string;
    slug: string;
    logoUrl: string | null;
    website: string | null;
  };
}

interface Page {
  items: AdminRow[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

const fetcher = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
};

const STATE_STYLE: Record<string, string> = {
  PUBLISHED: "border-[var(--ok)]/35 bg-[var(--ok)]/[0.08] text-[var(--ok)]",
  DRAFT: "border-line-strong bg-foreground/[0.05] text-muted",
  ARCHIVED: "border-[var(--warn)]/35 bg-[var(--warn)]/[0.08] text-[var(--warn)]",
};

const STATE_LABEL: Record<string, string> = {
  PUBLISHED: "Live",
  DRAFT: "Draft",
  ARCHIVED: "Archived",
};

/** The date form the `<input type="date">` wants. */
function dateInput(iso: string | null): string {
  return iso ? new Date(iso).toISOString().slice(0, 10) : "";
}

function rowToForm(row: AdminRow): FormValues {
  return {
    id: row.id,
    title: row.title,
    companyName: row.company.name,
    companyLogoUrl: row.company.logoUrl ?? "",
    companyWebsite: row.company.website ?? "",
    type: row.type,
    roleCategory: row.roleCategory,
    location: row.location ?? "",
    city: row.city ?? "",
    country: row.country ?? "",
    mode: row.mode,
    salaryMin: row.salaryMin?.toString() ?? "",
    salaryMax: row.salaryMax?.toString() ?? "",
    salaryCurrency: row.salaryCurrency ?? "",
    salaryPeriod: row.salaryPeriod ?? "month",
    salaryRaw: row.salaryRaw ?? "",
    skills: row.skills.join(", "),
    deadline: dateInput(row.deadline),
    postedAt: dateInput(row.postedAt),
    experienceLevel: row.experienceLevel,
    gradBatches: row.gradBatches.join(", "),
    degrees: row.degrees.join(", "),
    branches: row.branches.join(", "),
    descriptionText: row.descriptionText ?? "",
    applicationUrl: row.applicationUrl,
  };
}

export function AdminJobsView() {
  const { toast } = useToast();

  const [mode, setMode] = React.useState<
    { kind: "list" } | { kind: "form"; initial: FormValues }
  >({ kind: "list" });

  const [query, setQuery] = React.useState("");
  const [state, setState] = React.useState<string>("");
  const [pending, setPending] = React.useState<string | null>(null);

  const key = `/api/admin/opportunities?${new URLSearchParams({
    ...(query ? { q: query } : {}),
    ...(state ? { publication: state } : {}),
    limit: "50",
  })}`;

  const { data, error, isLoading, mutate } = useSWR<Page>(
    mode.kind === "list" ? key : null,
    fetcher,
    { revalidateOnFocus: false },
  );

  const counts = React.useMemo(() => {
    const items = data?.items ?? [];
    return {
      live: items.filter((i) => i.publication === "PUBLISHED").length,
      draft: items.filter((i) => i.publication === "DRAFT").length,
      archived: items.filter((i) => i.publication === "ARCHIVED").length,
    };
  }, [data]);

  async function move(row: AdminRow, publication: AdminRow["publication"]) {
    setPending(row.id);
    try {
      const response = await fetch(`/api/admin/opportunities/${row.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ publication }),
      });
      if (!response.ok) throw new Error(`Failed (${response.status})`);
      await mutate();
      toast(
        publication === "PUBLISHED"
          ? "Published"
          : publication === "ARCHIVED"
            ? "Archived"
            : "Moved back to drafts",
        publication === "PUBLISHED"
          ? `“${row.title}” is in the catalogue.`
          : `“${row.title}” is no longer public.`,
      );
    } catch (cause) {
      toast(
        "That did not go through",
        cause instanceof Error ? cause.message : "Unknown error.",
      );
    } finally {
      setPending(null);
    }
  }

  async function remove(row: AdminRow) {
    if (
      !window.confirm(
        `Delete “${row.title}” permanently? Archiving hides it and can be undone; this cannot.`,
      )
    )
      return;

    setPending(row.id);
    try {
      const response = await fetch(`/api/admin/opportunities/${row.id}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(body.error ?? `Failed (${response.status})`);
      }
      await mutate();
      toast("Deleted", `“${row.title}” is gone.`);
    } catch (cause) {
      toast(
        "Not deleted",
        cause instanceof Error ? cause.message : "Unknown error.",
      );
    } finally {
      setPending(null);
    }
  }

  if (mode.kind === "form") {
    return (
      <OpportunityForm
        initial={mode.initial}
        onCancel={() => setMode({ kind: "list" })}
        onSaved={(message) => {
          setMode({ kind: "list" });
          void mutate();
          toast("Saved", message);
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Listings"
        description="Opportunities added here, not fetched from a board. Published ones sit in the same catalogue as everything else."
        icon={ClipboardList}
        action={
          <Button onClick={() => setMode({ kind: "form", initial: EMPTY_FORM })}>
            <Plus />
            Add opportunity
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile label="Live" value={counts.live} />
        <StatTile label="Drafts" value={counts.draft} />
        <StatTile label="Archived" value={counts.archived} />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-2" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your listings"
            className="pl-9"
          />
        </div>
        <div className="flex gap-1.5">
          {[
            ["", "All"],
            ["PUBLISHED", "Live"],
            ["DRAFT", "Drafts"],
            ["ARCHIVED", "Archived"],
          ].map(([value, label]) => (
            <button
              key={value || "all"}
              onClick={() => setState(value)}
              className={cn(
                "rounded-lg border px-3 py-2 text-[13px] font-medium transition-colors",
                state === value
                  ? "border-brand bg-brand/10 text-foreground"
                  : "border-line-strong text-muted hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {isLoading && (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[68px] rounded-xl" />
          ))}
        </div>
      )}

      {error && (
        <Card className="text-[13.5px] text-muted">
          Could not load your listings: {String(error.message ?? error)}
        </Card>
      )}

      {data && data.items.length === 0 && (
        <EmptyState
          icon={ClipboardList}
          title={
            query || state
              ? "Nothing matches that"
              : "You have not added any listings yet"
          }
          description={
            query || state
              ? "Try a different search, or clear the filter."
              : "Anything you add here appears in the public catalogue alongside the listings we fetch — readers see no difference."
          }
          action={
            !query && !state ? (
              <Button
                onClick={() => setMode({ kind: "form", initial: EMPTY_FORM })}
              >
                <Plus />
                Add the first one
              </Button>
            ) : undefined
          }
        />
      )}

      {data && data.items.length > 0 && (
        <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
          {data.items.map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center gap-3 px-4 py-3.5"
            >
              <div className="min-w-[200px] flex-1">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "rounded-md border px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide",
                      STATE_STYLE[row.publication],
                    )}
                  >
                    {STATE_LABEL[row.publication]}
                  </span>
                  <p className="truncate text-[14.5px] font-semibold text-foreground">
                    {row.title}
                  </p>
                </div>
                <p className="mt-1 truncate text-[12.5px] text-muted">
                  {row.company.name}
                  {" · "}
                  {TYPE_LABELS[row.type] ?? row.type}
                  {row.location ? ` · ${row.location}` : ""}
                </p>
              </div>

              <div className="flex items-center gap-1.5">
                {pending === row.id && (
                  <Loader2 className="size-4 animate-spin text-muted-2" />
                )}

                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setMode({ kind: "form", initial: rowToForm(row) })}
                  disabled={pending === row.id}
                >
                  <Pencil />
                  Edit
                </Button>

                {row.publication === "PUBLISHED" ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => move(row, "DRAFT")}
                    disabled={pending === row.id}
                  >
                    <EyeOff />
                    Unpublish
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => move(row, "PUBLISHED")}
                    disabled={pending === row.id}
                  >
                    <Send />
                    Publish
                  </Button>
                )}

                {row.publication !== "ARCHIVED" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => move(row, "ARCHIVED")}
                    disabled={pending === row.id}
                  >
                    <Archive />
                    Archive
                  </Button>
                )}

                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => remove(row)}
                  disabled={pending === row.id}
                >
                  <Trash2 />
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
