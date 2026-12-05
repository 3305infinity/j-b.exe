"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  KanbanSquare,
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
import { Textarea } from "@/components/ui/input";
import { OrgMark } from "@/components/ui/opportunity-card";
import { EmptyState, PageHeader } from "@/components/ui/surface";
import { useApplications } from "@/hooks/use-applications";
import { getOpportunity } from "@/lib/repository";
import { STAGES, STAGE_VALUES, TYPE_META } from "@/lib/taxonomy";
import type { Application, ApplicationStage } from "@/lib/types";
import {
  cn,
  formatDeadline,
  formatRelativeFromIso,
  isUrgent,
} from "@/lib/utils";

function ApplicationCard({
  application,
  onDragStart,
  dragging,
}: {
  application: Application;
  onDragStart: (id: string) => void;
  dragging: boolean;
}) {
  const { moveStage, setStage, setNote, remove } = useApplications();
  const [editingNote, setEditingNote] = React.useState(false);
  const [draft, setDraft] = React.useState(application.note);

  const o = getOpportunity(application.opportunityId);
  if (!o) return null;

  const Icon = TYPE_META[o.type].icon;
  const index = STAGE_VALUES.indexOf(application.stage);
  const urgent = isUrgent(o.deadlineInDays);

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
        <OrgMark mark={o.companyMark} className="size-8 text-[11px]" />

        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-semibold leading-snug text-foreground">
            <Link
              href={`/opportunities/${o.id}`}
              className="transition-colors hover:text-brand-sky"
            >
              {o.title}
            </Link>
          </h3>
          <p className="truncate text-[11.5px] text-muted">{o.company}</p>
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Actions for ${o.title}`}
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
                onSelect={() => setStage(application.id, s.stage)}
              >
                <span className={cn("size-2 rounded-full", s.dot)} />
                {s.label}
              </DropdownMenuItem>
            ))}

            <DropdownMenuSeparator />

            <DropdownMenuItem
              onSelect={(e) => {
                e.preventDefault();
                setEditingNote(true);
              }}
            >
              <NotebookPen />
              Edit note
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href={`/opportunities/${o.id}`}>View listing</Link>
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              destructive
              onSelect={() => remove(application.id)}
            >
              <Trash2 />
              Remove from board
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Note */}
      {editingNote ? (
        <div className="mt-2.5">
          <Textarea
            autoFocus
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Add a note…"
            className="text-[12px]"
          />
          <div className="mt-2 flex gap-1.5">
            <Button
              size="sm"
              onClick={() => {
                setNote(application.id, draft);
                setEditingNote(false);
              }}
            >
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(application.note);
                setEditingNote(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        application.note && (
          <p className="mt-2.5 text-[11.5px] leading-snug text-muted-2">
            {application.note}
          </p>
        )
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-full border border-line bg-foreground/[0.03] px-2 py-0.5 text-[10.5px] text-muted">
          <Icon className="size-2.5" />
          {TYPE_META[o.type].label}
        </span>
        <span
          className={cn(
            "inline-flex items-center gap-1 text-[10.5px]",
            urgent ? "text-warn" : "text-muted-2",
          )}
        >
          <Clock className="size-2.5" />
          {formatDeadline(o.deadlineInDays)}
        </span>
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-1 border-t border-line pt-2">
        <button
          type="button"
          onClick={() => moveStage(application.id, -1)}
          disabled={index === 0}
          aria-label={`Move ${o.title} back a stage`}
          className="grid size-6 place-items-center rounded text-muted-2 transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-25"
        >
          <ChevronLeft className="size-3.5" />
        </button>

        <span className="text-[10px] uppercase tracking-[0.1em] text-muted-2">
          Updated {formatRelativeFromIso(application.updatedAt)}
        </span>

        <button
          type="button"
          onClick={() => moveStage(application.id, 1)}
          disabled={index === STAGE_VALUES.length - 1}
          aria-label={`Move ${o.title} forward a stage`}
          className="grid size-6 place-items-center rounded text-muted-2 transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:pointer-events-none disabled:opacity-25"
        >
          <ChevronRight className="size-3.5" />
        </button>
      </div>
    </motion.article>
  );
}

export function ApplicationsBoard() {
  const { applications, setStage, clearBoard } = useApplications();
  const { toast } = useToast();

  const [draggingId, setDraggingId] = React.useState<string | null>(null);
  const [overStage, setOverStage] = React.useState<ApplicationStage | null>(
    null,
  );

  function handleDrop(stage: ApplicationStage) {
    if (draggingId) setStage(draggingId, stage);
    setDraggingId(null);
    setOverStage(null);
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
          description="Hit Apply or Save on anything in Discover and it lands here. Then drag it across as things move."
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
        description="Drag a card between columns, or use the arrows. Everything saves to your browser."
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              clearBoard();
              toast(
                "Board cleared",
                "All tracked applications removed from your browser.",
              );
            }}
          >
            <RotateCcw />
            Clear board
          </Button>
        }
      />

      <div className="scrollbar-none flex gap-3 overflow-x-auto pb-4">
        {STAGES.map((stage) => {
          const cards = applications.filter((a) => a.stage === stage.stage);
          const isOver = overStage === stage.stage;

          return (
            <section
              key={stage.stage}
              onDragOver={(e) => {
                e.preventDefault();
                setOverStage(stage.stage);
              }}
              onDragLeave={() =>
                setOverStage((s) => (s === stage.stage ? null : s))
              }
              onDrop={() => handleDrop(stage.stage)}
              aria-label={`${stage.label} — ${cards.length} applications`}
              className={cn(
                "flex w-[268px] shrink-0 flex-col rounded-2xl border bg-surface/40 p-2.5 transition-colors",
                isOver
                  ? "border-brand/50 bg-brand/[0.07]"
                  : "border-line",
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
                    {stage.empty}
                  </p>
                )}
              </div>
            </section>
          );
        })}
      </div>

      <p className="text-[12px] text-muted-2">
        Your board is stored in this browser only — there is no account or
        server behind it.
      </p>
    </div>
  );
}
