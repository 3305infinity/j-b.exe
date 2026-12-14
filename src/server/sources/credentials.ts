import "server-only";

import { SOURCE_BLOCKERS } from "@/lib/sources/blockers";

/**
 * Whether each credential-gated source has what it needs — presence only.
 *
 * The *values* never leave this module. Everything here answers one
 * question, "is it set", so a status page can say "needs configuration"
 * without a secret ever reaching a response body, a log line or the
 * browser bundle. `server-only` makes importing it from a client component
 * a build error rather than a review comment.
 *
 * An empty or whitespace-only variable counts as absent: a key set to ""
 * in a deployment is a mistake, and reporting that source as configured
 * would send someone hunting through connector code for the real fault.
 */
function isSet(name: string): boolean {
  return (process.env[name] ?? "").trim().length > 0;
}

/**
 * `true` configured, `false` missing at least one variable, `null` when
 * this source needs no credentials at all.
 */
export function credentialsPresent(sourceId: string): boolean | null {
  const required = SOURCE_BLOCKERS[sourceId]?.requiredEnv;
  if (!required || required.length === 0) return null;
  return required.every(isSet);
}

/** The required variables that are missing, for an operator-facing hint. */
export function missingCredentials(sourceId: string): string[] {
  const required = SOURCE_BLOCKERS[sourceId]?.requiredEnv ?? [];
  return required.filter((name) => !isSet(name));
}
