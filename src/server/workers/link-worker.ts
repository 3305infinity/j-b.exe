import "server-only";

import { Worker } from "bullmq";

import { checkLinkBatch, pendingLinkCount } from "@/server/links/checker";
import {
  QUEUE_NAMES,
  QUEUE_PREFIX,
  WORKER_TUNING,
  getRedis,
} from "@/server/queue";

/**
 * Verifies application links off the request path.
 *
 * Concurrency is deliberately 1. The checker already paces itself per host,
 * but running several of these at once would defeat that — and the work is
 * not urgent. A link that goes stale is found on the next pass, which is
 * soon enough for something that changes on the scale of days.
 */
export function startLinkCheckWorker(): Worker | null {
  const connection = getRedis();
  if (!connection) return null;

  return new Worker(
    QUEUE_NAMES.linkCheck,
    async (job) => {
      const { opportunityIds, limit } = job.data ?? {};
      const summary = await checkLinkBatch(limit ?? 50, opportunityIds);

      console.log(
        `[link-check] ${summary.checked} checked — ${summary.ok} ok, ` +
          `${summary.redirected} redirected, ${summary.dead} dead, ` +
          `${summary.unreachable} unreachable, ${summary.blocked} blocked ` +
          `(${await pendingLinkCount()} still pending)`,
      );

      return summary;
    },
    { connection, concurrency: 1, prefix: QUEUE_PREFIX, ...WORKER_TUNING },
  );
}
