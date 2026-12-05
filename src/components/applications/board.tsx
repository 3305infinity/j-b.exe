"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  KanbanSquare,
  Link2,
  MoreVertical,
  NotebookPen,
  RotateCcw,
  Trash2,
} from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input, Textarea } from "@/components/ui/input";
import { OrgMark } from "@/components/ui/opportunity-card";
import { EmptyState, PageHeader } from "@/components/ui/surface";
import { useApplications } from "@/hooks/use-applications";
import { describeDeadline, type TrackedApplication, type TrackerStage } from "@/lib/api";
import { toTypeKey } from "@/lib/enums";
import { STAGES, STAGE_VALUES, TYPE_META } from "@/lib/taxonomy";
import { cn, formatRelativeFromIso } from "@/lib/utils";

/**
 * The application tracker.
 *
 * Everything on this board was put here by an explicit action — nothing is
 * added when a user opens an employer's application form, because pressing
 * Apply is not evidence of having applied. The board is the user's own record
 * and must only ever contain what they told it.
 *
 * Changes persist to Postgres through `/api/applications`. Moves are
 * optimistic, and a failed request rolls the card back to where it was rather
 * than leaving it in a column the server disagrees with.
 */

/** ISO date → the `yyyy-mm-dd` a date input expects. */
function toDateInput(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

type Panel = "note" | "date" | "link" | null;

function ApplicationCard({
  application,
  onDragStart,
  dragging,
}: {
  application: TrackedApplication;
  onDragStart: (id: string) => void;
  dragging: boolean;
}) {
  const { moveStage, setStage, setNote, setLink, setAppliedAt, remove } =
    useApplications();
  const { toast } = useToast();

  const [panel, setPanel] = React.useState<Panel>(null);
  const [noteDraft, setNoteDraft] = React.useState(application.note);
  const [linkDraft, setLinkDraft] = React.useState(application.link ?? "");

  const job = application.job;
  const meta = TYPE_META[toTypeKey(job.type)];
  const Icon = meta?.icon;
  const index = STAGE_VALUES.indexOf(application.stage);
  const deadline = describeDeadline(job.deadline);

  /** Any mutation can fail; the hook rolls back, this explains why. */
  const guard = React.useCallback(
    async (run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (e) {
        toast(
          "Change not saved",
          e instanceof Error ? e.message : "Please try again.",
        );
      }
    },
    [toast],
  );

  return (
    <motion.article
      layout
      layoutId={application.id}
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: dragging ? 0.4 : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97 }}
      transition={{ duration: 0.18 }}
      draggable
      onDragStart={() => onDragStart(application.id)}
      className={cn(
        "cursor-grab rounded-xl border border-line bg-surface p-3 active:cursor-grabbing",
        "transition-[border-color] hover:border-line-strong",
      )}
    >
      <div className="flex items-start gap-2.5">
        <OrgMark mark={job.companyMark} className="size-8 text-[11px]" />

        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-semibold leading-snug text-foreground">
            <Link
              href={`/opportunities/${job.id}`}
              className="transition-colors hover:text-brand-sky"
            >
              {job.title}
            </Link>
          </h3>
          <p className="truncate text-[11.5px] text-muted">{job.company}</p>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Actions for ${job.title}`}
              className="shrink-0 rounded-md p-1 text-muted-2 transition-colors hover:text-foreground"
            >
              <MoreVertical className="size-3.5" />
            </button>
          </DropdownMenuTrigger>

          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Move to</DropdownMenuLabel>
            {STAGES.map((s) => (
              <DropdownMenuItem
                key={s.stage}
                disabled={s.stage === application.stage}
                onSelect={() =>
                  guard(() =>
                    setStage(application.id, s.stage as TrackerStage),
                  )
                }
              >
                <span className={cn("size-2 rounded-full", s.dot)} />
                {s.label}
              </DropdownMenuItem>
            ))}

            <DropdownMenuSeparator />

            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                setPanel("note");
              }}
            >
              <NotebookPen />
              {application.note ? "Edit note" : "Add note"}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                setPanel("date");
              }}
            >
              <CalendarDays />
              Set application date
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                setPanel("link");
              }}
            >
              <Link2 />
              {application.link ? "Edit link" : "Add link"}
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem asChild>
              <Link href={`/opportunities/${job.id}`}>View listing</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <a
                href={job.applicationUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink />
                Open original posting
              </a>
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              destructive
              onSelect={() => guard(() => remove(application.id))}
            >
              <Trash2 />
              Remove from board
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Inline editors */}
      {panel === "note" && (
        <div className="mt-2.5">
          <Textarea
            autoFocus
            rows={3}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder="Recruiter name, referral, what you sent…"
            className="text-[12px]"
          />
          <div className="mt-2 flex gap-1.5">
            <Button
              size="sm"
              onClick={async () => {
                await guard(() => setNote(application.id, noteDraft));
                setPanel(null);
              }}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setNoteDraft(application.note);
                setPanel(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {panel === "date" && (
        <div className="mt-2.5 space-y-2">
          <label className="block text-[11px] text-muted-2">
            Date you actually applied
          </label>
          <Input
            autoFocus
            type="date"
            defaultValue={toDateInput(application.appliedAt)}
            max={new Date().toISOString().slice(0, 10)}
            onChange={async (e) => {
              const value = e.target.value;
              await guard(() =>
                setAppliedAt(
                  application.id,
                  value ? new Date(value).toISOString() : null,
                ),
              );
            }}
            className="text-[12px]"
          />
          <Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
            Done
          </Button>
        </div>
      )}

      {panel === "link" && (
        <div className="mt-2.5 space-y-2">
          <label className="block text-[11px] text-muted-2">
            Your application, portal or email thread
          </label>
          <Input
            autoFocus
            type="url"
            value={linkDraft}
            onChange={(e) => setLinkDraft(e.target.value)}
            placeholder="https://…"
            className="text-[12px]"
          />
          <div className="flex gap-1.5">
            <Button
              size="sm"
              onClick={async () => {
                await guard(() =>
                  setLink(application.id, linkDraft.trim() || null),
                );
                setPanel(null);
              }}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setLinkDraft(application.link ?? "");
                setPanel(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {panel === null && application.note && (
        <p className="mt-2.5 whitespace-pre-wrap text-[11.5px] leading-snug text-muted-2">
          {application.note}
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {meta && (
          <span className="inline-flex items-center gap-1 rounded-full border border-line bg-foreground/[0.03] px-2 py-0.5 text-[10.5px] text-muted">
            {Icon && <Icon className="size-2.5" />}
            {meta.label}
          </span>
        )}

        <span
          className={cn(
            "inline-flex items-center gap-1 text-[10.5px]",
            deadline?.urgent ? "text-warn" : "text-muted-2",
          )}
        >
          <Clock className="size-2.5" />
          {deadline?.label ?? "No deadline stated"}
        </span>

        {application.appliedAt && (
          <span className="inline-flex items-center gap-1 text-[10.5px] text-muted-2">
            <CalendarDays className="size-2.5" />
            Applied {application.appliedAt.slice(0, 10)}
          </span>
        )}

        {application.link && (
          <a
            href={application.link}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[10.5px] text-brand-sky hover:underline"
          >
            <Link2 className="size-2.5" />
            Link
          </a>
        )}
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-1 border-t border-line pt-2">
        <button
          type="button"
          onClick={() => guard(() => moveStage(application.id, -1))}
          disabled={index <= 0}
          aria-label={`Move ${job.title} back a stage`}
          className="grid size-6 place-items-center rounded text-muted-2 transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-25"
        >
          <ChevronLeft className="size-3.5" />
        </button>

        <span className="text-[10px] uppercase tracking-[0.1em] text-muted-2">
          Updated {formatRelativeFromIso(application.updatedAt)}
        </span>

        <button
          type="button"
          onClick={() => guard(() => moveStage(application.id, 1))}
          disabled={index === STAGE_VALUES.length - 1}
          aria-label={`Move ${job.title} forward a stage`}
          className="grid size-6 place-items-center rounded text-muted-2 transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-25"
        >
          <ChevronRight className="size-3.5" />
        </button>
      </div>
    </motion.article>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * Progress across the board.
 *
 * "Response rate" is only meaningful once something has been submitted, so
 * with nothing submitted it reads "—" rather than 0% — a rate with no
 * denominator is not a rate, and 0% would read as rejection.
 */
function BoardStats({ applications }: { applications: TrackedApplication[] }) {
  const count = (stage: TrackerStage) =>
    applications.filter((a) => a.stage === stage).length;

  const submitted = applications.filter(
    (a) => a.stage !== "interested",
  ).length;
  const advanced =
    count("assessment") + count("interview") + count("offer");
  const responseRate =
    submitted > 0 ? Math.round((advanced / submitted) * 100) : null;

  const tiles = [
    { label: "Tracked", value: String(applications.length) },
    { label: "Submitted", value: String(submitted) },
    {
      label: "Moved forward",
      value: responseRate === null ? "—" : `${responseRate}%`,
      hint:
        responseRate === null
          ? "Nothing submitted yet"
          : `${advanced} of ${submitted} submitted`,
    },
    { label: "Offers", value: String(count("offer")) },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-4">
      {tiles.map((t) => (
        <div
          key={t.label}
          className="rounded-xl border border-line bg-surface/50 p-3"
        >
          <p className="text-[11px] uppercase tracking-[0.08em] text-muted-2">
            {t.label}
          </p>
          <p className="mt-1 text-[22px] font-semibold leading-none text-foreground">
            {t.value}
          </p>
          {t.hint && (
            <p className="mt-1.5 text-[11px] text-muted-2">{t.hint}</p>
          )}
        </div>
      ))}
    </div>
  );
}

export function ApplicationsBoard() {
  const { applications, setStage, clearBoard, isLoading, error, refresh } =
    useApplications();
  const { toast } = useToast();

  const [draggingId, setDraggingId] = React.useState<string | null>(null);
  const [overStage, setOverStage] = React.useState<TrackerStage | null>(null);
  const [query, setQuery] = React.useState("");
  const [confirmClear, setConfirmClear] = React.useState(false);

  const needle = query.trim().toLowerCase();
  const visible = needle
    ? applications.filter(
        (a) =>
          a.job.title.toLowerCase().includes(needle) ||
          a.job.company.toLowerCase().includes(needle) ||
          a.note.toLowerCase().includes(needle),
      )
    : applications;

  async function handleDrop(stage: TrackerStage) {
    const id = draggingId;
    setDraggingId(null);
    setOverStage(null);
    if (!id) return;

    try {
      await setStage(id, stage);
    } catch (e) {
      toast(
        "Could not move that card",
        e instanceof Error ? e.message : "Please try again.",
      );
    }
  }

  async function onClear() {
    try {
      await clearBoard();
      setConfirmClear(false);
      toast("Board cleared", "Every tracked application has been removed.");
    } catch (e) {
      toast(
        "Could not clear the board",
        e instanceof Error ? e.message : "Please try again.",
      );
    }
  }

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader icon={KanbanSquare} title="Applications" />
        <EmptyState
          icon={AlertTriangle}
          title="Could not load your board"
          description={error.message}
          action={
            <Button variant="secondary" onClick={() => refresh()}>
              Try again
            </Button>
          }
        />
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <PageHeader icon={KanbanSquare} title="Applications" />
        <div className="scrollbar-none flex gap-3 overflow-x-auto pb-4">
          {STAGES.map((s) => (
            <div
              key={s.stage}
              className="h-56 w-[268px] shrink-0 animate-pulse rounded-2xl border border-line bg-surface/40"
            />
          ))}
        </div>
      </div>
    );
  }

  if (applications.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          icon={KanbanSquare}
          title="Applications"
          description="Every opportunity you're tracking, from first glance to final answer."
        />
        <EmptyState
          icon={KanbanSquare}
          title="Your board is empty"
          description="Press Track on any listing in Discover and it lands here at Interested. Opening an employer's form never adds a card on its own — only you decide what counts as applied."
          action={
            <Button asChild>
              <Link href="/explore">Find something to apply to</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        icon={KanbanSquare}
        title="Applications"
        description="Drag a card between columns, or use the arrows. Changes save as you make them."
        action={
          confirmClear ? (
            <span className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={onClear}
                className="border-rose-400/40 text-rose-300 hover:bg-rose-400/10"
              >
                Delete {applications.length}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmClear(false)}
              >
                Cancel
              </Button>
            </span>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmClear(true)}
            >
              <RotateCcw />
              Clear board
            </Button>
          )
        }
      />

      <BoardStats applications={applications} />

      <Input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter the board by role, company or note…"
        aria-label="Filter tracked applications"
        className="h-10 max-w-sm"
      />

      <div className="scrollbar-none flex gap-3 overflow-x-auto pb-4">
        {STAGES.map((stage) => {
          const cards = visible.filter((a) => a.stage === stage.stage);
          const isOver = overStage === stage.stage;

          return (
            <section
              key={stage.stage}
              onDragOver={(e) => {
                e.preventDefault();
                setOverStage(stage.stage as TrackerStage);
              }}
              onDragLeave={() =>
                setOverStage((s) => (s === stage.stage ? null : s))
              }
              onDrop={() => handleDrop(stage.stage as TrackerStage)}
              aria-label={`${stage.label} — ${cards.length} applications`}
              className={cn(
                "flex w-[268px] shrink-0 flex-col rounded-2xl border bg-surface/40 p-2.5 transition-colors",
                isOver ? "border-brand/50 bg-brand/[0.07]" : "border-line",
              )}
            >
              <div className="flex items-center justify-between gap-2 px-1.5 pb-3 pt-1">
                <h2 className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                  <span className={cn("size-2 rounded-full", stage.dot)} />
                  {stage.label}
                </h2>
                <span className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-muted">
                  {cards.length}
                </span>
              </div>

              <div className="flex min-h-[80px] flex-1 flex-col gap-2.5">
                <AnimatePresence mode="popLayout">
                  {cards.map((a) => (
                    <ApplicationCard
                      key={a.id}
                      application={a}
                      dragging={draggingId === a.id}
                      onDragStart={setDraggingId}
                    />
                  ))}
                </AnimatePresence>

                {cards.length === 0 && (
                  <p className="rounded-xl border border-dashed border-line px-3 py-6 text-center text-[12px] text-muted-2">
                    {needle ? "Nothing matches that filter." : stage.empty}
                  </p>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <p className="text-[12px] text-muted-2">
        Your board is tied to this browser&apos;s session. There is no login
        yet, so clearing site data will detach it.
      </p>
    </div>
  );
}
