"use client";

import * as React from "react";
import Link from "next/link";
import {
  Bookmark,
  Briefcase,
  Clock,
  GraduationCap,
  KanbanSquare,
  MapPin,
  Radio,
  Wallet,
} from "lucide-react";

import { ApplyAction } from "@/components/explore/apply-action";
import { FreshnessBadge } from "@/components/explore/freshness-badge";
import { LinkWarning } from "@/components/explore/link-status";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { OrgMark } from "@/components/ui/opportunity-card";
import { useApplications } from "@/hooks/use-applications";
import { useRequireAuth } from "@/hooks/use-auth";
import { useSaved } from "@/hooks/use-saved";
import {
  describeCompensation,
  describeDeadline,
  describeEligibility,
  describePlace,
  describeWhoCanApply,
  describePosted,
  type JobCard as JobCardData,
} from "@/lib/api";
import { categoryForType } from "@/lib/categories";
import { toModeKey, toTypeKey } from "@/lib/enums";
import { scriptLabel } from "@/lib/script";
import { MODE_LABEL, TYPE_META } from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

function Meta({
  icon: Icon,
  children,
  className,
}: {
  icon: typeof MapPin;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("flex items-center gap-1.5 text-[12.5px]", className)}>
      <Icon className="size-3.5 shrink-0 text-muted-2" />
      {children}
    </span>
  );
}

export function JobCard({
  job,
  className,
  trimProse = false,
}: {
  job: JobCardData;
  /**
   * Merged over the card's own chrome.
   *
   * Exists so a caller that puts this card inside its own bordered shell
   * can neutralise the border and background here — two nested borders
   * read as a card inside a card. `cn` is tailwind-merge, so `border-0`
   * genuinely replaces the border class rather than losing to it on
   * source order. Nothing else about the card changes.
   */
  className?: string;
  /**
   * Caps the three rows an employer can write a paragraph into: the pay
   * sentence, the eligibility note, and the skills list.
   *
   * ## Why only the text, and not the card
   *
   * The carousel gives every slide one fixed height, set by the tallest
   * card in either shelf. One Skydio internship was 465px against about
   * 290px for everything else, entirely because it had a three-line
   * compensation sentence and a paragraph of eligibility — one listing
   * setting the height of twelve cards.
   *
   * Squeezing the card itself — smaller padding, tighter gaps, a smaller
   * org mark — was tried and rejected: it changes how every card looks
   * in order to fix what one card says. Trimming the prose fixes the
   * cause. The card's padding, its gaps, its mark and its type sizes are
   * exactly the same here as on Explore; only the long sentences are
   * shorter.
   *
   * ## What a reader loses, and does not
   *
   * Nothing is hidden: a clamped line shows its ellipsis, the skills
   * list shows how many more there are, and `title` carries the full
   * text for a hover or a screen reader. No row is dropped, so a stated
   * requirement never reads as unstated. `View details` is on the same
   * card and the detail page is untouched.
   */
  trimProse?: boolean;
}) {
  const { isSaved, toggleSaved } = useSaved();
  const { track, byOpportunity } = useApplications();
  const { ensureSignedIn } = useRequireAuth();
  const { toast } = useToast();

  const [busy, setBusy] = React.useState<"save" | "track" | null>(null);

  /** How many skill chips the card previews before the "+N" count. */
  const skillsShown = trimProse ? 4 : 6;

  const meta = TYPE_META[toTypeKey(job.type)];
  const Icon = meta?.icon;
  const saved = isSaved(job.id);
  const tracked = byOpportunity(job.id);

  const pay = describeCompensation(job.compensation);
  const deadline = describeDeadline(job.deadline);
  const posted = describePosted(job.postedAt);
  const eligibility = describeEligibility(job.eligibility);
  const whoCanApply = describeWhoCanApply(job.eligibility, job.experienceLevel);
  const category = categoryForType(job.type);
  const mode = toModeKey(job.mode);
  const script = scriptLabel(job.title);
  const place = describePlace(job.location, job.country);

  async function onSave() {
    // Sends a signed-out visitor to login carrying this page as the return
    // destination, so they come back to this exact job and can press again.
    if (!ensureSignedIn()) return;

    setBusy("save");
    try {
      await toggleSaved(job.id);
    } catch (error) {
      toast(
        "Could not save",
        error instanceof Error ? error.message : "Please try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  /**
   * Adds the job to the board at "Interested".
   *
   * Separate from Apply on purpose: opening an employer's form is not the
   * same as having applied, so pressing Apply never writes to the tracker.
   */
  async function onTrack() {
    if (!ensureSignedIn()) return;

    setBusy("track");
    try {
      const result = await track(job.id, "interested");
      toast(
        result.alreadyTracked ? "Already on your board" : "Added to your board",
        result.alreadyTracked
          ? "You are already tracking this one."
          : "Move it along as things progress.",
      );
    } catch (error) {
      toast(
        "Could not track",
        error instanceof Error ? error.message : "Please try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <article
      className={cn(
        "group relative rounded-xl border border-line bg-surface p-4 transition-colors duration-200 hover:border-line-strong hover:bg-foreground/[0.02] sm:p-5",
        className,
      )}
    >
      <div className="flex gap-4">
        <OrgMark mark={job.companyMark} className="size-12 shrink-0 text-[14px]" />

        <div className="min-w-0 flex-1">
          {/*
            Not `flex-wrap`. Wrapping is decided from each item's content
            size, before any shrinking, so a long title pushed the save
            button onto a row of its own however small `min-w-0` let the
            title get — a stray bookmark floating under the company name,
            and a wasted row on exactly the cards that could least afford
            one. `min-w-0 flex-1` on the text and `shrink-0` on the
            button keeps the button in the corner and lets the title wrap
            inside its own column, which is where it should wrap.
          */}
          <div className="flex items-start justify-between gap-x-3">
            <div className="min-w-0 flex-1">
              {/*
                `dir="auto"` so a title in a right-to-left script renders in
                its own direction. The browser decides from the first strong
                character, which is a defined rule rather than a guess about
                the language.
              */}
              <h3
                dir="auto"
                className="text-[15.5px] font-semibold leading-snug text-foreground"
              >
                <Link
                  href={`/opportunities/${job.id}`}
                  className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:underline"
                >
                  {job.title}
                </Link>
              </h3>
              <p className="mt-0.5 text-[13px] text-muted">
                {job.company}
                {job.sources.length > 0 && ` · via ${job.sources.join(", ")}`}
              </p>
            </div>

            <button
              type="button"
              onClick={onSave}
              disabled={busy === "save"}
              aria-pressed={saved}
              aria-label={saved ? "Remove from saved" : "Save opportunity"}
              className={cn(
                "relative z-10 shrink-0 rounded-lg border border-line p-2 transition-colors disabled:opacity-50",
                saved
                  ? "border-brand/40 bg-brand/15 text-brand-sky"
                  : "text-muted-2 hover:border-line-strong hover:text-foreground",
              )}
            >
              <Bookmark className={cn("size-4", saved && "fill-current")} />
            </button>
          </div>

          {/* Badges */}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {meta && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/35 bg-brand/15 px-2.5 py-0.5 text-[11.5px] font-medium text-brand-sky">
                {Icon && <Icon className="size-3" />}
                {meta.label}
              </span>
            )}

            {/* Which of the five categories this belongs to. Omitted when the
                category name would just repeat the type above it. */}
            {category && category.types.length > 1 && (
              <span className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted-2">
                {category.label}
              </span>
            )}

            {mode && (
              <span className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                {MODE_LABEL[mode]}
              </span>
            )}

            {/*
              The employer published this title in another writing system.
              The title above is shown exactly as they wrote it — we have no
              translation, and inventing an English one would be inventing a
              job title. This badge names the script, which the characters
              decide; it does not claim to name the language, which they do
              not.
            */}
            {script && (
              <span
                className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted-2"
                title="Posted by the employer in this writing system. The title is shown unchanged — we do not translate listings."
              >
                {script}
              </span>
            )}

            {tracked && (
              <span className="rounded-full border border-violet-400/30 bg-violet-400/10 px-2.5 py-0.5 text-[11.5px] font-medium text-violet-300">
                On your board
              </span>
            )}

            {job.intelligenceStatus === "NOT_EXTRACTED" && (
              <span
                className="rounded-full border border-line bg-foreground/[0.03] px-2.5 py-0.5 text-[11.5px] text-muted-2"
                title="Extraction has not run for this listing yet. The original posting is complete and the application link works."
              >
                Not yet analysed
              </span>
            )}
          </div>

          {/* Meta */}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-muted">
            {/*
              The employer's wording, then the country we resolved from it —
              and only when the wording does not already say so. The reader
              can see which country bucket a listing is in, which is what
              the India-first ordering and every country filter run on,
              without the raw text being rewritten to match.
            */}
            <Meta
              icon={MapPin}
              className={job.location ? undefined : "text-muted-2"}
            >
              {place.text}
              {place.country && (
                <span className="text-muted-2">· {place.country}</span>
              )}
            </Meta>

            {/*
              Pay, deadline and posting date appear when the employer gave
              them, and are absent when it did not.

              All three used to print a sentence explaining the absence —
              "Not specified by employer", "No deadline specified by
              employer", "Posting date not provided". Most listings state
              none of the three, so most cards carried three lines of
              apology and no facts, and the rows that did have a figure
              were buried among them.

              Nothing is invented to fill the gap: a missing stipend is
              still missing, and the listing page still explains the
              difference between "no deadline" and "none stated". The
              card just stops narrating it.
            */}
            {pay.tone !== "unknown" && (
              <Meta
                icon={Wallet}
                className={cn(
                  pay.tone === "unpaid" && "text-warn",
                  /*
                    Some employers write the pay as a sentence rather
                    than a figure — one listing's ran to three lines and
                    set the height of every card in its shelf. This
                    keeps it to one line and truncates the rest rather
                    than dropping the row, so the reader still sees that
                    pay was stated and what it starts at.
                  */
                  trimProse && "min-w-0 max-w-full",
                )}
              >
                <span
                  title={pay.detail ?? (trimProse ? pay.label : undefined)}
                  className={cn(trimProse && "truncate")}
                >
                  {pay.label}
                </span>
              </Meta>
            )}

            {deadline && (
              <Meta
                icon={Clock}
                className={deadline.urgent ? "font-medium text-warn" : undefined}
              >
                {deadline.label}
              </Meta>
            )}

            {/*
              The employer's own date from the source feed, never
              backfilled from createdAt or firstSeenAt.
            */}
            {posted && <Meta icon={Radio}>{posted}</Meta>}

            {/* Only when it warrants attention — a tick on every card is noise. */}
            {job.freshness.state !== "fresh" && (
              <FreshnessBadge freshness={job.freshness} />
            )}

            {/* Only renders for links we know are broken. */}
            <LinkWarning link={job.link} />
          </div>

          {/* Skills the employer actually asked for. Inferred ones are never
              shown here — they appear on the detail page, labelled.

              Compact shows four rather than six, which is about one row
              rather than two. The overflow count is the same mechanism
              the card already used past six: the reader is told how many
              more there are, so a shorter cut is a smaller preview and
              not a quieter one. */}
          {job.requiredSkills.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {job.requiredSkills.slice(0, skillsShown).map((skill) => (
                <span
                  key={skill}
                  className="rounded-md border border-line bg-foreground/[0.03] px-2 py-0.5 text-[11.5px] text-muted"
                >
                  {skill}
                </span>
              ))}
              {job.requiredSkills.length > skillsShown && (
                <span className="px-1 text-[11.5px] text-muted-2">
                  +{job.requiredSkills.length - skillsShown}
                </span>
              )}
            </div>
          )}

          {/*
            Who can apply, always shown — including when the employer said
            nothing. An internship that names no batch is not open to every
            batch; it is one whose employer did not say, and rendering
            nothing there invites the reader to assume otherwise.

            `trimProse` is the one exception, and only because the card
            around it already works the other way: pay, deadline and
            posting date are each dropped when the employer gave nothing,
            precisely so a card is not three lines of apology and no
            facts. On a carousel slide, where the height is shared and a
            row of "not specified" costs a row that a real fact could
            have used, this row follows the same rule as its neighbours.
            Explore and the detail page still state the absence, and
            `View details` is on the slide.
          */}
          {(!trimProse ||
            whoCanApply.batchKnown ||
            whoCanApply.experienceKnown) && (
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {(!trimProse || whoCanApply.batchKnown) && (
                <span
                  className={cn(
                    "flex items-center gap-1.5 text-[12px]",
                    whoCanApply.batchKnown ? "text-muted" : "text-muted-2",
                  )}
                >
                  <GraduationCap className="size-3.5 shrink-0" />
                  {whoCanApply.batch}
                </span>
              )}

              {(!trimProse || whoCanApply.experienceKnown) && (
                <span className="flex items-center gap-1.5 text-[12px] text-muted">
                  <Briefcase className="size-3.5 shrink-0 text-muted-2" />
                  {whoCanApply.experience}
                </span>
              )}
            </div>
          )}

          {/*
            The rest of what the employer stated: CGPA, backlogs, branch.

            Clamped to one line under `trimProse`. Most listings put a
            few words here — "CSE", "PhD", "No active backlogs" — and
            those fit. A few write a paragraph, and one of those
            paragraphs was setting the height of every card in the
            shelf. A clamp shows its own ellipsis, so the reader can see
            the sentence continues and `View details` is on the same
            card — unlike dropping the row, which would make a stated
            requirement look unstated. `title` carries the full text for
            a hover or a screen reader.
          */}
          {eligibility && (
            <p
              className={cn(
                "mt-1.5 text-[11.5px] leading-relaxed text-muted-2",
                trimProse && "line-clamp-1",
              )}
              title={trimProse ? eligibility : undefined}
            >
              {eligibility}
            </p>
          )}

          {/* Actions */}
          <div className="relative z-10 mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <ApplyAction
              jobId={job.id}
              applicationUrl={job.applicationUrl}
              /*
               * Naming the board only when there is one. The fallback used
               * to read "Apply on source", which was both meaningless and
               * a tell: a listing we entered by hand has no board, and the
               * reader has no business being able to spot the difference.
               */
              label={
                job.sources[0]
                  ? `${meta?.applyLabel ?? "Apply"} on ${job.sources[0]}`
                  : (meta?.applyLabel ?? "Apply")
              }
            />

            <Button size="sm" variant="secondary" asChild>
              <Link href={`/opportunities/${job.id}`}>View details</Link>
            </Button>

            {!tracked && (
              <Button
                size="sm"
                variant="ghost"
                onClick={onTrack}
                disabled={busy === "track"}
              >
                <KanbanSquare />
                {busy === "track" ? "Adding…" : "Track"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
