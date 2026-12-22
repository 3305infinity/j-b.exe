/**
 * Who runs the recurring work: the persistent worker, or GitHub Actions.
 *
 * ## The problem this prevents
 *
 * `scheduleAllSources()` registers a BullMQ scheduler per source the
 * moment a worker boots. A scheduled GitHub Actions workflow running
 * `npm run ingest` does the same work by a different route — it drives
 * the pipeline directly and never touches Redis.
 *
 * Both at once is not a crash. It is worse than a crash: two syncs of the
 * same board overlap, each sees listings the other is mid-write on, and
 * the API quota of the employer's ATS is spent twice for one catalogue.
 * Nothing in the logs says "this ran twice".
 *
 * So ownership is explicit and singular. `SCHEDULER_OWNER` names the one
 * thing allowed to drive each recurring task, and the worker consults it
 * before registering a scheduler.
 *
 * ## Why the default is `worker`
 *
 * Because that is what this repository does today. A deployment that
 * never sets the variable behaves exactly as it did before this file
 * existed, which is the only safe default for a coordination switch:
 * forgetting to set it must not silently stop ingestion.
 *
 * ## What Actions cannot take over
 *
 * Notification delivery, alert scans and match scans stay with the worker
 * under every setting. They are queue consumers with no CLI entry point —
 * there is no `npm run notify` that drains them — and an instant alert
 * delivered on a three-hour cron is not an instant alert. If the worker
 * is not running, those do not run, and that is a stated limitation
 * rather than something this switch papers over.
 */

export type SchedulerOwner = "worker" | "actions";

/**
 * Recurring tasks that have a queue-free CLI equivalent, and so can be
 * driven by a scheduled workflow instead of a resident consumer.
 *
 * Each maps to the command a workflow runs:
 *
 *   ingestion       -> npm run ingest -- --registered
 *   extractionSweep -> npm run drain  -- --run --limit N
 *   linkCheck       -> npm run links  -- --all
 *   expiry          -> npm run ingest -- --expire
 */
export const DELEGABLE_TASKS = [
  "ingestion",
  "extractionSweep",
  "linkCheck",
  "expiry",
] as const;

export type DelegableTask = (typeof DELEGABLE_TASKS)[number];

export function schedulerOwner(): SchedulerOwner {
  const raw = (process.env.SCHEDULER_OWNER ?? "").trim().toLowerCase();
  return raw === "actions" ? "actions" : "worker";
}

/**
 * Whether the worker should register a scheduler for this task.
 *
 * Note what this does *not* do: it never stops the worker from
 * *consuming* a queue. A job already waiting — one an operator enqueued
 * by hand, or one left over from before the switch — is still processed.
 * Only the recurring producer is withheld, so flipping this cannot strand
 * work in Redis.
 */
export function workerOwnsTask(task: DelegableTask): boolean {
  if (schedulerOwner() === "worker") return true;

  /*
   * Only the tasks with a queue-free CLI equivalent can be handed over.
   * Anything else stays with the worker whatever the variable says —
   * `SCHEDULER_OWNER=actions` must not silently disable a scheduler that
   * no workflow is there to replace.
   */
  return !DELEGABLE_TASKS.includes(task);
}

/** One line for the worker's boot log, so ownership is never a guess. */
export function describeOwnership(): string {
  const owner = schedulerOwner();
  if (owner === "worker") {
    return "Scheduler owner: worker (set SCHEDULER_OWNER=actions to hand ingestion, extraction, link checks and expiry to GitHub Actions)";
  }
  return (
    "Scheduler owner: actions — this worker will NOT schedule ingestion, " +
    "extraction sweeps, link checks or expiry. It still consumes any job " +
    "already queued, and still runs notifications."
  );
}
