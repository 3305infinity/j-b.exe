"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Bookmark,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileText,
  GraduationCap,
  Info,
  KanbanSquare,
  Lightbulb,
  ListChecks,
  MapPin,
  Quote,
  Radio,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";

import { DetailEngagement } from "@/components/engagement/detail-engagement";
import { useToast } from "@/components/providers/toast-provider";
import { EligibilityPanel } from "@/components/explore/eligibility-panel";
import { ApplyAction } from "@/components/explore/apply-action";
import {
  FreshnessBadge,
  FreshnessNotice,
} from "@/components/explore/freshness-badge";
import { JobCard } from "@/components/explore/job-card";
import { Button } from "@/components/ui/button";
import { OrgMark } from "@/components/ui/opportunity-card";
import { Card, CardTitle } from "@/components/ui/surface";
import { useApplications } from "@/hooks/use-applications";
import { useRequireAuth } from "@/hooks/use-auth";
import { useRecordView } from "@/hooks/use-my-opportunities";
import { useViewTracking } from "@/hooks/use-view-tracking";
import { useSaved } from "@/hooks/use-saved";
import {
  describeCompensation,
  describeDeadline,
  describePosted,
  type Evidence,
  type ExtractedSkill,
  type JobDetail,
} from "@/lib/api";
import { toModeKey, toRoleCategoryKey, toTypeKey } from "@/lib/enums";
import { scriptLabel } from "@/lib/script";
import {
  MODE_LABEL,
  ROLE_CATEGORY_LABEL,
  STAGE_META,
  TYPE_META,
} from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

/**
 * The job detail page.
 *
 * This is the only surface with room to show *where* a value came from, so it
 * shows it. Three rules drive the layout:
 *
 *  1. **The employer's own words come first.** The original description is
 *     rendered in full, unedited, before any of our extraction.
 *  2. **Explicit and inferred never mix.** Required and preferred skills are
 *     what the employer asked for. Inferred skills live in a separate block
 *     that says, in plain words, that the employer did not ask for them.
 *  3. **Unknown is shown as unknown.** A field extraction looked for and did
 *     not find reads "not stated", never a blank, a zero, or a guess.
 */

/* -------------------------------------------------------------------------- */
/*                                  Pieces                                    */
/* -------------------------------------------------------------------------- */

function Fact({
  icon: Icon,
  label,
  value,
  tone,
  detail,
}: {
  icon: typeof MapPin;
  label: string;
  value: string;
  tone?: "warn" | "muted";
  detail?: string | null;
}) {
  return (
    <div className="rounded-xl border border-line bg-foreground/[0.02] p-3">
      <p className="flex items-center gap-1.5 text-[11.5px] text-muted-2">
        <Icon className="size-3.5" />
        {label}
      </p>
      <p
        className={cn(
          "mt-1.5 text-[13.5px] font-medium text-foreground",
          tone === "warn" && "text-warn",
          tone === "muted" && "text-muted-2",
        )}
      >
        {value}
      </p>
      {detail && <p className="mt-1 text-[11px] text-muted-2">{detail}</p>}
    </div>
  );
}

/** How confident the extractor was, in words rather than a bare number. */
function confidenceLabel(confidence: number): string {
  if (confidence >= 0.85) return "high confidence";
  if (confidence >= 0.6) return "moderate confidence";
  return "low confidence";
}

const METHOD_LABEL: Record<string, string> = {
  "source-field": "provided as structured data by the source",
  pattern: "matched in the description text",
  taxonomy: "matched against the skill taxonomy",
  llm: "proposed by a language model from the description",
  inference: "derived from other fields",
};

/**
 * The quote a value was taken from.
 *
 * Without this, an extracted requirement is an assertion the reader has to
 * take on faith. With it, they can check it against the posting themselves.
 */
function EvidenceNote({
  evidence,
  className,
}: {
  evidence: Pick<
    Evidence<unknown>,
    "snippet" | "confidence" | "method" | "assertion" | "note"
  >;
  className?: string;
}) {
  const inferred = evidence.assertion === "inferred";

  return (
    <div
      className={cn(
        "mt-2 rounded-lg border px-3 py-2",
        inferred
          ? "border-amber-400/25 bg-amber-400/[0.05]"
          : "border-line bg-foreground/[0.02]",
        className,
      )}
    >
      {evidence.snippet ? (
        <p className="flex gap-1.5 text-[11.5px] italic leading-relaxed text-muted">
          <Quote className="mt-0.5 size-3 shrink-0 text-muted-2" />
          <span>&ldquo;{evidence.snippet.trim()}&rdquo;</span>
        </p>
      ) : (
        <p className="text-[11.5px] text-muted-2">
          {evidence.note ?? "No supporting quote recorded."}
        </p>
      )}

      <p className="mt-1.5 text-[10.5px] uppercase tracking-[0.06em] text-muted-2">
        {inferred ? "Inferred by J*B Finder" : "Stated by the employer"} ·{" "}
        {METHOD_LABEL[evidence.method] ?? evidence.method} ·{" "}
        {confidenceLabel(evidence.confidence)}
      </p>
    </div>
  );
}

/** A labelled row inside the eligibility table. */
function EligibilityRow({
  label,
  evidence,
  render,
}: {
  label: string;
  evidence: Evidence<unknown>;
  render: (value: never) => string;
}) {
  const known = evidence.value !== null && evidence.value !== undefined;

  return (
    <div className="border-b border-line py-3 last:border-b-0">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[12.5px] text-muted">{label}</span>
        <span
          className={cn(
            "text-[13px] font-medium",
            known ? "text-foreground" : "text-muted-2",
          )}
        >
          {/* Not stated is a real answer, and the only honest one here. */}
          {known ? render(evidence.value as never) : "Not stated"}
        </span>
      </div>

      {known && <EvidenceNote evidence={evidence} />}
    </div>
  );
}

function SkillPills({
  skills,
  tone,
}: {
  skills: ExtractedSkill[];
  tone: "required" | "preferred" | "inferred";
}) {
  const styles = {
    required: "border-brand/40 bg-brand/15 text-foreground",
    preferred: "border-line-strong bg-foreground/[0.04] text-muted",
    inferred: "border-amber-400/25 bg-amber-400/[0.06] text-amber-200/80",
  }[tone];

  return (
    <div className="flex flex-wrap gap-1.5">
      {skills.map((s) => (
        <span
          key={`${s.skillId}-${s.requirement}`}
          title={s.snippet ? `“${s.snippet.trim()}”` : undefined}
          className={cn(
            "rounded-md border px-2.5 py-1 text-[12px]",
            styles,
          )}
        >
          {s.name}
        </span>
      ))}
    </div>
  );
}

/** Bulleted list from an evidence-bearing array field. */
function EvidenceList({
  title,
  icon: Icon,
  evidence,
  emptyNote,
}: {
  title: string;
  icon: typeof ListChecks;
  evidence: Evidence<string[]> | undefined;
  emptyNote: string;
}) {
  const items = evidence?.value ?? [];

  return (
    <Card>
      <CardTitle>
        <Icon className="size-4 text-muted-2" />
        {title}
      </CardTitle>

      {items.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-muted-2">{emptyNote}</p>
      ) : (
        <>
          <ul className="mt-3 space-y-2">
            {items.map((item, i) => (
              <li
                key={i}
                className="flex gap-2 text-[13.5px] leading-relaxed text-muted"
              >
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-brand-sky" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
          {evidence && evidence.assertion === "inferred" && (
            <EvidenceNote evidence={evidence} />
          )}
        </>
      )}
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/*                                   View                                     */
/* -------------------------------------------------------------------------- */

export function OpportunityDetailView({ job }: { job: JobDetail }) {
  const { isSaved, toggleSaved } = useSaved();
  const { track, byOpportunity } = useApplications();
  const { ensureSignedIn } = useRequireAuth();
  const { toast } = useToast();
  const recordView = useRecordView();

  const [busy, setBusy] = React.useState<"save" | "track" | null>(null);

  /*
   * Records that this listing was opened.
   *
   * Feeds "recently viewed" on My Opportunities, and nothing else — it is
   * not used to rank, and it never leaves the account. Fire-and-forget: a
   * failed write must not interrupt reading the page.
   */
  React.useEffect(() => {
    recordView(job.id);
  }, [job.id, recordView]);

  /*
   * The public view counter, which is a different fact from the line above.
   *
   * `recordView` is personal: it feeds "recently viewed" on My
   * Opportunities, is keyed to the account and never leaves it. This one is
   * the community number shown on the card, deduplicated per viewer per UTC
   * day and stored against an opaque key rather than a user id. They are
   * deliberately not merged — one is private history, the other is public
   * aggregate, and a single table would have to be both.
   */
  useViewTracking(job.id);

  const intel = job.intelligence;
  const saved = isSaved(job.id);
  const tracked = byOpportunity(job.id);

  const typeMeta = TYPE_META[toTypeKey(job.type)];
  const TypeIcon = typeMeta?.icon;
  const modeKey = toModeKey(job.mode);
  const roleKey = toRoleCategoryKey(job.roleCategory);
  const titleScript = scriptLabel(job.title);

  const deadline = describeDeadline(job.deadline);
  const posted = describePosted(job.postedAt);

  // Falls back to the source's own salary fields when extraction has not run,
  // which keeps "undisclosed" honest rather than implying unpaid.
  const pay = describeCompensation(
    intel?.compensation ?? {
      kind: "undisclosed",
      raw: job.salary.raw,
      currency: job.salary.currency,
      period: job.salary.period,
      min: job.salary.min,
      max: job.salary.max,
      monthlyInrMin: null,
      monthlyInrMax: null,
      isApproximate: false,
    },
  );

  const primarySource = job.sources.find((s) => s.isPrimary) ?? job.sources[0];
  /*
   * Not every listing came from a feed. The provenance card below is
   * written in the language of boards — "last seen at source", "still
   * appearing in this source's feed" — which is both wrong and a tell for
   * a listing entered by hand. Where that language does not apply, the
   * card says less rather than saying something untrue.
   */
  const hasSources = job.sources.length > 0;
  const applyLabel = typeMeta?.applyLabel ?? "Apply";

  async function onSave() {
    if (!ensureSignedIn()) return;
    setBusy("save");
    try {
      await toggleSaved(job.id);
    } catch (e) {
      toast("Could not save", e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(null);
    }
  }

  /**
   * Adds the job to the board. Separate from Apply on purpose — opening an
   * employer's form is not the same as having applied.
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
    } catch (e) {
      toast("Could not track", e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <Link
        href="/explore"
        className="inline-flex items-center gap-1.5 text-[13px] text-muted transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" />
        Back to Discover
      </Link>

      <FreshnessNotice freshness={job.freshness} />

      {/* Header */}
      <div className="rounded-2xl border border-line bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start gap-4">
          <OrgMark mark={job.company.mark} className="size-14 text-[16px]" />

          <div className="min-w-0 flex-1">
            {/*
              The employer's own title, verbatim and in its own direction.
              If it is in another writing system a badge below says so — we
              do not hold a translation, and writing an English title here
              would be writing a job title the employer never published.
            */}
            <h1
              dir="auto"
              className="text-[22px] font-semibold leading-tight text-foreground sm:text-[26px]"
            >
              {job.title}
            </h1>
            <p className="mt-1 text-[14px] text-muted">{job.company.name}</p>

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {typeMeta && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/35 bg-brand/15 px-2.5 py-0.5 text-[11.5px] font-medium text-brand-sky">
                  {TypeIcon && <TypeIcon className="size-3" />}
                  {typeMeta.label}
                </span>
              )}
              {titleScript && (
                <span
                  className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted-2"
                  title="Posted by the employer in this writing system. The title is shown unchanged — we do not translate listings."
                >
                  {titleScript}
                </span>
              )}
              {modeKey && (
                <span className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                  {MODE_LABEL[modeKey]}
                </span>
              )}
              {roleKey && (
                <span className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5 text-[11.5px] text-muted">
                  {ROLE_CATEGORY_LABEL[roleKey]}
                </span>
              )}
              {tracked && (
                <span className="rounded-full border border-violet-400/30 bg-violet-400/10 px-2.5 py-0.5 text-[11.5px] font-medium text-violet-300">
                  {STAGE_META[tracked.stage]?.label ?? "On your board"}
                </span>
              )}
              <FreshnessBadge
                freshness={job.freshness}
                className="rounded-full border border-line bg-foreground/[0.04] px-2.5 py-0.5"
              />
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-5">
          <ApplyAction
            size="md"
            jobId={job.id}
            applicationUrl={job.applicationUrl}
            label={`${applyLabel} on ${primarySource?.sourceId ?? "the source site"}`}
          />

          <Button variant="secondary" onClick={onSave} disabled={busy === "save"}>
            <Bookmark className={cn(saved && "fill-current")} />
            {saved ? "Saved" : "Save"}
          </Button>

          {!tracked && (
            <Button variant="ghost" onClick={onTrack} disabled={busy === "track"}>
              <KanbanSquare />
              {busy === "track" ? "Adding…" : "Track this"}
            </Button>
          )}

          <p className="ml-auto text-[11.5px] text-muted-2">
            Applying happens on the employer&apos;s own site. We never submit
            anything for you.
          </p>
        </div>

        {/* What the community has done with this listing. */}
        <DetailEngagement opportunityId={job.id} />
      </div>

      {/* Facts */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact
          icon={MapPin}
          label="Location"
          value={job.location ?? "Not stated"}
          tone={job.location ? undefined : "muted"}
        />
        <Fact
          icon={Wallet}
          label="Compensation"
          value={pay.label}
          tone={pay.tone === "unknown" ? "muted" : undefined}
          detail={pay.detail}
        />
        <Fact
          icon={CalendarClock}
          label="Deadline"
          value={deadline?.label ?? "No deadline stated"}
          tone={deadline?.urgent ? "warn" : deadline ? undefined : "muted"}
          detail={
            job.deadline ? new Date(job.deadline).toDateString() : undefined
          }
        />
        <Fact
          icon={Radio}
          label="Posted"
          value={posted ?? "Date not stated"}
          tone={posted ? undefined : "muted"}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          {/* The employer's own words, first and unedited. */}
          <Card>
            <CardTitle>
              <FileText className="size-4 text-muted-2" />
              The original posting
            </CardTitle>

            {job.description.text ? (
              <div className="mt-3 whitespace-pre-wrap text-[13.5px] leading-relaxed text-muted">
                {job.description.text}
              </div>
            ) : (
              <p className="mt-3 text-[12.5px] text-muted-2">
                This source did not provide a description. Open the original
                posting for the full details.
              </p>
            )}

            <p className="mt-4 border-t border-line pt-3 text-[11.5px] text-muted-2">
              Reproduced from the source without edits. Everything below is our
              reading of it.
            </p>
          </Card>

          {intel ? (
            <>
              <EvidenceList
                title="Responsibilities"
                icon={ListChecks}
                evidence={intel.responsibilities}
                emptyNote="No responsibilities section was found in this posting."
              />

              <EvidenceList
                title="Qualifications the employer asked for"
                icon={ShieldCheck}
                evidence={intel.qualifications}
                emptyNote="No qualifications section was found in this posting."
              />

              {intel.requiredDocuments.value &&
                intel.requiredDocuments.value.length > 0 && (
                  <EvidenceList
                    title="Documents to prepare"
                    icon={FileText}
                    evidence={intel.requiredDocuments}
                    emptyNote=""
                  />
                )}

              {/* Skills — explicit and inferred, visibly separated. */}
              <Card>
                <CardTitle>
                  <Sparkles className="size-4 text-muted-2" />
                  Skills
                </CardTitle>

                <div className="mt-4 space-y-4">
                  <div>
                    <p className="mb-2 text-[12px] font-medium text-foreground">
                      Required by the employer
                    </p>
                    {intel.requiredSkills.length > 0 ? (
                      <SkillPills
                        skills={intel.requiredSkills}
                        tone="required"
                      />
                    ) : (
                      <p className="text-[12.5px] text-muted-2">
                        The posting did not list required skills.
                      </p>
                    )}
                  </div>

                  {intel.preferredSkills.length > 0 && (
                    <div>
                      <p className="mb-2 text-[12px] font-medium text-foreground">
                        Nice to have
                      </p>
                      <SkillPills
                        skills={intel.preferredSkills}
                        tone="preferred"
                      />
                    </div>
                  )}

                  {intel.inferredSkills.length > 0 && (
                    <div className="rounded-xl border border-amber-400/25 bg-amber-400/[0.04] p-3">
                      <p className="flex items-center gap-1.5 text-[12px] font-medium text-amber-200/90">
                        <Lightbulb className="size-3.5" />
                        Likely relevant — our guess, not the employer&apos;s ask
                      </p>
                      <p className="mb-2.5 mt-1 text-[11.5px] leading-relaxed text-muted-2">
                        We inferred these from the description. The employer did
                        not list them, and not having them does not make you
                        ineligible.
                      </p>
                      <SkillPills
                        skills={intel.inferredSkills}
                        tone="inferred"
                      />
                    </div>
                  )}
                </div>
              </Card>
            </>
          ) : (
            <Card>
              <CardTitle>
                <Info className="size-4 text-muted-2" />
                Requirements not analysed yet
              </CardTitle>
              <p className="mt-3 text-[13px] leading-relaxed text-muted">
                We have not run extraction on this listing, so there is no
                breakdown of skills, eligibility or compensation to show. The
                original posting above is complete, and the application link
                works either way.
              </p>
            </Card>
          )}

          {job.skills.length > 0 && !intel && (
            <Card>
              <CardTitle>Tags from the source</CardTitle>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {job.skills.map((s) => (
                  <span
                    key={s}
                    className="rounded-md border border-line bg-foreground/[0.03] px-2.5 py-1 text-[12px] text-muted"
                  >
                    {s}
                  </span>
                ))}
              </div>
            </Card>
          )}
        </div>

        {/* Sidebar */}
        <aside className="space-y-5">
          {/* The personalised answer, above the raw requirements. */}
          <EligibilityPanel jobId={job.id} />

          {/* What the employer stated, each line with the quote behind it. */}
          <Card>
            <CardTitle>
              <GraduationCap className="size-4 text-muted-2" />
              Eligibility
            </CardTitle>

            {intel ? (
              <>
                <div className="mt-2">
                  <EligibilityRow
                    label="Graduation batch"
                    evidence={intel.eligibility.gradBatches}
                    render={(v: number[]) => v.join(", ")}
                  />
                  <EligibilityRow
                    label="Minimum CGPA"
                    evidence={intel.eligibility.minCgpa}
                    render={(v: number) => String(v)}
                  />
                  <EligibilityRow
                    label="Backlogs allowed"
                    evidence={intel.eligibility.maxBacklogs}
                    render={(v: number) => (v === 0 ? "None" : `Up to ${v}`)}
                  />
                  <EligibilityRow
                    label="Degree"
                    evidence={intel.eligibility.degrees}
                    render={(v: string[]) => v.join(", ")}
                  />
                  <EligibilityRow
                    label="Branch"
                    evidence={intel.eligibility.branches}
                    render={(v: string[]) => v.join(", ")}
                  />
                  <EligibilityRow
                    label="Minimum experience"
                    evidence={intel.eligibility.minExperienceYears}
                    render={(v: number) =>
                      v === 0 ? "None required" : `${v} year${v === 1 ? "" : "s"}`
                    }
                  />
                </div>

                <p className="mt-3 border-t border-line pt-3 text-[11.5px] leading-relaxed text-muted-2">
                  &ldquo;Not stated&rdquo; means the posting said nothing about
                  it — not that there is no requirement. Check the original
                  before ruling yourself out.
                </p>
              </>
            ) : (
              <p className="mt-3 text-[12.5px] text-muted-2">
                Not analysed yet. Read the original posting for eligibility
                details.
              </p>
            )}
          </Card>

          {/* Compensation detail */}
          <Card>
            <CardTitle>
              <Wallet className="size-4 text-muted-2" />
              Compensation
            </CardTitle>

            <p
              className={cn(
                "mt-3 text-[15px] font-medium",
                pay.tone === "unknown" ? "text-muted-2" : "text-foreground",
              )}
            >
              {pay.label}
            </p>
            {pay.detail && (
              <p className="mt-1 text-[12px] text-muted-2">{pay.detail}</p>
            )}

            {intel?.compensation.isApproximate && (
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted-2">
                Any monthly-INR figure is our conversion for comparison, not the
                employer&apos;s wording
                {intel.compensation.conversionRateDate
                  ? ` (rates as of ${intel.compensation.conversionRateDate})`
                  : ""}
                .
              </p>
            )}

            {intel?.compensationEvidence?.snippet && (
              <EvidenceNote evidence={intel.compensationEvidence} />
            )}
          </Card>

          {/* Provenance */}
          <Card>
            <CardTitle>
              <Info className="size-4 text-muted-2" />
              Where this came from
            </CardTitle>

            <div className="mt-3 space-y-3">
              {job.sources.map((s) => (
                <div key={`${s.sourceId}-${s.externalId}`}>
                  <p className="flex items-center gap-1.5 text-[12.5px] text-foreground">
                    {s.sourceId}
                    {s.isPrimary && (
                      <span className="rounded bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] uppercase tracking-[0.06em] text-muted-2">
                        primary
                      </span>
                    )}
                  </p>
                  <a
                    href={s.externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-0.5 block truncate text-[11.5px] text-brand-sky hover:underline"
                  >
                    {s.externalUrl}
                  </a>
                  <p className="mt-0.5 text-[11px] text-muted-2">
                    First seen {new Date(s.firstSeenAt).toDateString()}
                  </p>
                </div>
              ))}

              {!hasSources && (
                <p className="text-[12px] leading-relaxed text-muted-2">
                  Listed directly on J*B Finder. Use the apply link to reach
                  the organiser’s own page.
                </p>
              )}
            </div>

            {/*
              Four dates, because they answer four different questions. A
              single "updated" timestamp hides whether a listing changed or
              was merely seen again.
            */}
            <dl className="mt-3 space-y-1.5 border-t border-line pt-3 text-[11.5px]">
              {(
                [
                  ["First discovered", job.freshness.firstSeenAt],
                  [
                    hasSources ? "Last seen at source" : "Last checked",
                    job.freshness.lastSeenAt,
                  ],
                  ["Last confirmed live", job.freshness.lastVerifiedAt],
                  ["Details last changed", job.freshness.contentUpdatedAt],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-muted-2">{label}</dt>
                  <dd className="shrink-0 text-muted">
                    {new Date(value).toDateString()}
                  </dd>
                </div>
              ))}
            </dl>

            <p className="mt-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-2">
              <Clock className="mt-px size-3 shrink-0" />
              {!hasSources
                ? "We do not test the application link itself — open it to be sure."
                : job.freshness.stillListedAtSource
                  ? "Still appearing in this source's feed. We do not test the application link itself — open it to be sure."
                  : "No longer appearing in this source's feed."}
            </p>

            {intel && (
              <p className="mt-2 text-[11.5px] text-muted-2">
                Requirements extracted {new Date(intel.extractedAt).toDateString()}{" "}
                by {intel.pipeline.join(" + ") || "rules"}.
              </p>
            )}
          </Card>

          {intel?.warnings && intel.warnings.length > 0 && (
            <Card>
              <CardTitle>
                <Info className="size-4 text-amber-300" />
                Extraction caveats
              </CardTitle>
              <ul className="mt-3 space-y-1.5">
                {intel.warnings.map((w, i) => (
                  <li key={i} className="text-[12px] leading-relaxed text-muted-2">
                    {w}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>

      {job.similar.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-[15px] font-semibold text-foreground">
            Similar roles
          </h2>
          {job.similar.map((s) => (
            <JobCard key={s.id} job={s} />
          ))}
        </section>
      )}
    </div>
  );
}
