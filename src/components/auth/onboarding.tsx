"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, SkipForward } from "lucide-react";

import { safeNext } from "@/components/auth/login-form";
import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/input";
import { mutateJson, type UserProfile } from "@/lib/api";
import { toDbEnum } from "@/lib/enums";
import {
  BRANCHES,
  DEGREES,
  MODES,
  ROLE_CATEGORIES,
  SKILLS,
  TYPES,
} from "@/lib/taxonomy";
import { cn } from "@/lib/utils";

/**
 * Onboarding.
 *
 * Three short steps, every one of them skippable. Nothing here gates access
 * to the catalog — a user who closes this can browse, search and save jobs
 * immediately, which is why the only required field is a name they almost
 * certainly already gave at sign-up.
 *
 * What the optional fields buy is a real eligibility answer. A job that says
 * "2027 batch, CGPA 7+" can only be checked against a profile that states
 * those things, so each step says what it unlocks rather than demanding the
 * data. Left blank, eligibility reports INSUFFICIENT_INFO and names the
 * missing field — it never guesses and never silently passes.
 */

/** The years the UI offers. The API accepts a wider range for later edits. */
const GRAD_YEARS = [2026, 2027, 2028, 2029, 2030];

const POPULAR_LOCATIONS = [
  "Bengaluru",
  "Hyderabad",
  "Pune",
  "Delhi NCR",
  "Mumbai",
  "Chennai",
  "Remote",
];

type Draft = Pick<
  UserProfile,
  | "name"
  | "college"
  | "gradYear"
  | "degree"
  | "branch"
  | "cgpa"
  | "backlogs"
  | "skills"
  | "preferredRoles"
  | "preferredLocations"
  | "preferredModes"
  | "preferredTypes"
  | "expectedStipend"
>;

function Chip({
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
        "rounded-md border px-2.5 py-1 text-[12px] transition-colors",
        active
          ? "border-brand/50 bg-brand/20 text-foreground"
          : "border-line bg-foreground/[0.02] text-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Short names for the three steps, and what each one is for.
 *
 * The header used to show three identical bars and "Step 1 of 3". Bars
 * for done and current were painted the same colour, so the indicator
 * said how far along you were and nothing about where you were; and
 * because the upcoming steps were unnamed, "of 3" was a demand for two
 * unknown quantities. An expert review on 2026-12-22 read the first
 * marker as merely "selected", which is exactly what it looked like.
 *
 * Naming them is the whole fix: two more steps you can see the shape of
 * are a short form, and two you cannot are an interrogation.
 */
const STEP_NAMES = ["About you", "Your skills", "What you want"] as const;

const STEP_PURPOSE = [
  "where you study, so batch and branch requirements can be checked",
  "what you can do, so matches are about your skills",
  "the kind of opportunity you want, so the best ones come first",
] as const;

function StepHeader({
  step,
  total,
  title,
  description,
}: {
  step: number;
  total: number;
  title: string;
  description: string;
}) {
  const nextName = STEP_NAMES[step + 1];
  const nextPurpose = STEP_PURPOSE[step + 1];

  return (
    <div>
      {/*
        An ordered list rather than decorative bars, so the sequence is
        real to a screen reader too. Each state is carried by text in the
        list item, not only by colour — `aria-current="step"` marks where
        the user is, and the done/current/upcoming words are read out.
      */}
      <ol className="flex items-start gap-1.5">
        {Array.from({ length: total }).map((_, i) => {
          const done = i < step;
          const current = i === step;

          return (
            <li
              key={i}
              aria-current={current ? "step" : undefined}
              className="min-w-0 flex-1"
            >
              <span
                className={cn(
                  "block rounded-full transition-colors",
                  // Current is twice the height of the others, so the step
                  // you are on is distinguishable from the ones you have
                  // finished without relying on the colour difference.
                  current ? "h-1.5 bg-brand" : "h-1",
                  done && "bg-brand/50",
                  !done && !current && "bg-foreground/[0.08]",
                )}
              />
              <span
                className={cn(
                  "mt-1.5 block truncate text-[10.5px] leading-tight",
                  current
                    ? "font-semibold text-foreground"
                    : done
                      ? "text-muted"
                      : "text-muted-2",
                )}
              >
                {STEP_NAMES[i] ?? `Step ${i + 1}`}
              </span>
              <span className="sr-only">
                {done ? " — completed" : current ? " — current step" : " — not started"}
              </span>
            </li>
          );
        })}
      </ol>

      <p className="mt-4 text-[11.5px] uppercase tracking-[0.1em] text-muted">
        Step {step + 1} of {total}
      </p>
      <h1 className="mt-1 text-[21px] font-semibold leading-tight text-foreground">
        {title}
      </h1>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted">
        {description}
      </p>

      {/*
        What is still ahead, named. Every step is skippable, which is
        worth saying here rather than only on the button — the cost of
        continuing is the thing a person is weighing at this point.
      */}
      {nextName ? (
        <p className="mt-2.5 text-[12px] leading-relaxed text-muted">
          Next:{" "}
          <span className="font-medium text-foreground">{nextName}</span> —{" "}
          {nextPurpose}. Every step can be skipped.
        </p>
      ) : (
        <p className="mt-2.5 text-[12px] leading-relaxed text-muted">
          Last step. You can change any of this later in your profile.
        </p>
      )}
    </div>
  );
}

export function Onboarding({ initialName }: { initialName: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useToast();
  const next = safeNext(params.get("next"));

  const [step, setStep] = React.useState(0);
  const [busy, setBusy] = React.useState(false);

  const [draft, setDraft] = React.useState<Draft>({
    name: initialName,
    college: null,
    gradYear: null,
    degree: null,
    branch: null,
    cgpa: null,
    backlogs: null,
    skills: [],
    preferredRoles: [],
    preferredLocations: [],
    preferredModes: [],
    preferredTypes: [],
    expectedStipend: null,
  });

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  type ListKey = {
    [K in keyof Draft]: Draft[K] extends string[] ? K : never;
  }[keyof Draft];

  const toggle = (key: ListKey, value: string) =>
    setDraft((d) => {
      const list = d[key];
      return {
        ...d,
        [key]: list.includes(value)
          ? list.filter((v) => v !== value)
          : [...list, value],
      };
    });

  /** Saves whatever has been filled in and marks onboarding done. */
  async function finish(skipped = false) {
    setBusy(true);
    try {
      await mutateJson("/api/me", "PATCH", {
        ...draft,
        completeOnboarding: true,
      });
      toast(
        skipped ? "Skipped for now" : "You're all set",
        skipped
          ? "You can fill this in from your profile whenever you like."
          : "Everything here is editable from your profile.",
      );
      router.replace(next);
      router.refresh();
    } catch (error) {
      toast(
        "Could not save that",
        error instanceof Error ? error.message : "Please try again.",
      );
      setBusy(false);
    }
  }

  const steps = [
    {
      title: `Nice to meet you${draft.name ? `, ${draft.name.split(" ")[0]}` : ""}`,
      description:
        "Where you study. This is what lets us check batch and branch requirements instead of guessing at them.",
      body: (
        <div className="space-y-4">
          <div>
            <Label className="mb-1.5" htmlFor="ob-name">
              Full name
            </Label>
            <Input
              id="ob-name"
              value={draft.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="Riya Sharma"
            />
          </div>

          <div>
            <Label className="mb-1.5" htmlFor="ob-college">
              College
            </Label>
            <Input
              id="ob-college"
              value={draft.college ?? ""}
              onChange={(e) => set("college", e.target.value || null)}
              placeholder="NIT Trichy"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <Label className="mb-1.5" htmlFor="ob-grad">
                Graduation year
              </Label>
              <Select
                id="ob-grad"
                value={draft.gradYear ?? ""}
                onChange={(e) =>
                  set("gradYear", e.target.value ? Number(e.target.value) : null)
                }
              >
                <option value="">Not sure yet</option>
                {GRAD_YEARS.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <Label className="mb-1.5" htmlFor="ob-degree">
                Degree
              </Label>
              <Select
                id="ob-degree"
                value={draft.degree ?? ""}
                onChange={(e) => set("degree", e.target.value || null)}
              >
                <option value="">Skip</option>
                {DEGREES.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            </div>

            <div>
              <Label className="mb-1.5" htmlFor="ob-branch">
                Branch
              </Label>
              <Select
                id="ob-branch"
                value={draft.branch ?? ""}
                onChange={(e) => set("branch", e.target.value || null)}
              >
                <option value="">Skip</option>
                {BRANCHES.filter((b) => b !== "Any").map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label className="mb-1.5" htmlFor="ob-cgpa">
                CGPA <span className="text-muted-2">(optional)</span>
              </Label>
              <Input
                id="ob-cgpa"
                type="number"
                min={0}
                max={10}
                step={0.01}
                value={draft.cgpa ?? ""}
                onChange={(e) =>
                  set("cgpa", e.target.value ? Number(e.target.value) : null)
                }
                placeholder="8.2"
              />
            </div>
            <div>
              <Label className="mb-1.5" htmlFor="ob-backlogs">
                Active backlogs <span className="text-muted-2">(optional)</span>
              </Label>
              <Input
                id="ob-backlogs"
                type="number"
                min={0}
                max={50}
                value={draft.backlogs ?? ""}
                onChange={(e) =>
                  set("backlogs", e.target.value ? Number(e.target.value) : null)
                }
                placeholder="0"
              />
            </div>
          </div>

          <p className="text-[11.5px] leading-relaxed text-muted-2">
            Leave anything blank and we simply say &ldquo;can&rsquo;t
            tell&rdquo; on jobs that require it. A blank CGPA is never read as
            a zero, and never as a pass.
          </p>
        </div>
      ),
    },
    {
      title: "What can you do?",
      description:
        "Pick the skills you'd actually put on a résumé. We use these to show overlap with a posting — never to decide whether you qualify.",
      body: (
        <div className="space-y-5">
          <div>
            <Label className="mb-2">
              Skills
              <span className="ml-2 font-normal text-muted-2">
                {draft.skills.length} selected
              </span>
            </Label>
            <div className="flex flex-wrap gap-1.5">
              {SKILLS.map((s) => (
                <Chip
                  key={s}
                  active={draft.skills.includes(s)}
                  onClick={() => toggle("skills", s)}
                >
                  {s}
                </Chip>
              ))}
            </div>
          </div>

          <div>
            <Label className="mb-2">Roles you&apos;re after</Label>
            <div className="flex flex-wrap gap-1.5">
              {ROLE_CATEGORIES.map((r) => {
                const value = toDbEnum(r.value);
                return (
                  <Chip
                    key={r.value}
                    active={draft.preferredRoles.includes(value)}
                    onClick={() => toggle("preferredRoles", value)}
                  >
                    {r.label}
                  </Chip>
                );
              })}
            </div>
          </div>
        </div>
      ),
    },
    {
      title: "What are you looking for?",
      description:
        "Preferences, not filters. Discover still shows everything — this just shapes what we put in front of you first.",
      body: (
        <div className="space-y-5">
          <div>
            <Label className="mb-2">Opportunity types</Label>
            <div className="flex flex-wrap gap-1.5">
              {TYPES.map((t) => {
                const value = toDbEnum(t.type);
                return (
                  <Chip
                    key={t.type}
                    active={draft.preferredTypes.includes(value)}
                    onClick={() => toggle("preferredTypes", value)}
                  >
                    {t.label}
                  </Chip>
                );
              })}
            </div>
          </div>

          <div>
            <Label className="mb-2">Work mode</Label>
            <div className="flex flex-wrap gap-1.5">
              {MODES.map((m) => {
                const value = toDbEnum(m.value);
                return (
                  <Chip
                    key={m.value}
                    active={draft.preferredModes.includes(value)}
                    onClick={() => toggle("preferredModes", value)}
                  >
                    {m.label}
                  </Chip>
                );
              })}
            </div>
          </div>

          <div>
            <Label className="mb-2">Preferred locations</Label>
            <div className="flex flex-wrap gap-1.5">
              {POPULAR_LOCATIONS.map((l) => (
                <Chip
                  key={l}
                  active={draft.preferredLocations.includes(l)}
                  onClick={() => toggle("preferredLocations", l)}
                >
                  {l}
                </Chip>
              ))}
            </div>
          </div>

          <div>
            <Label className="mb-1.5" htmlFor="ob-stipend">
              Expected stipend, per month{" "}
              <span className="text-muted-2">(optional)</span>
            </Label>
            <Input
              id="ob-stipend"
              type="number"
              min={0}
              step={5000}
              value={draft.expectedStipend ?? ""}
              onChange={(e) =>
                set(
                  "expectedStipend",
                  e.target.value ? Number(e.target.value) : null,
                )
              }
              placeholder="₹ 40000"
            />
          </div>
        </div>
      ),
    },
  ];

  const current = steps[step];
  const isLast = step === steps.length - 1;

  return (
    <div className="rounded-2xl border border-line bg-surface/80 p-6 backdrop-blur-xl sm:p-7">
      <StepHeader
        step={step}
        total={steps.length}
        title={current.title}
        description={current.description}
      />

      <div className="mt-6">{current.body}</div>

      <div className="mt-7 flex items-center gap-2 border-t border-line pt-5">
        {step > 0 && (
          <Button
            variant="ghost"
            onClick={() => setStep((s) => s - 1)}
            disabled={busy}
          >
            <ArrowLeft />
            Back
          </Button>
        )}

        <Button
          variant="ghost"
          className="ml-auto text-muted-2"
          onClick={() => finish(true)}
          disabled={busy}
        >
          <SkipForward />
          Skip for now
        </Button>

        {isLast ? (
          <Button onClick={() => finish(false)} disabled={busy}>
            <Check />
            {busy ? "Saving…" : "Finish"}
          </Button>
        ) : (
          <Button onClick={() => setStep((s) => s + 1)} disabled={busy}>
            Continue
            <ArrowRight />
          </Button>
        )}
      </div>
    </div>
  );
}
