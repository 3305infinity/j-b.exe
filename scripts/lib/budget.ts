/**
 * Connection budgets, with no imports.
 *
 * Deliberately free of `@prisma/client` and of anything `server-only`:
 * a diagnostic that reports how many connections a script may open
 * should not have to load an ORM — or fail, as `worker:status` first
 * did, because the module it asked happened to be server-only.
 *
 * Supabase's session pooler allows 15 clients for the whole project.
 * The split these defaults assume:
 *
 *     next dev / server   DATABASE_POOL_MAX         5
 *     worker              DATABASE_POOL_MAX         4
 *     one CLI script      SCRIPT_DATABASE_POOL_MAX  3
 *                                                  --
 *                                                  12, leaving headroom
 *
 * for Supabase's own auth_query session and whatever else shares the
 * project. Nothing here raises a budget; raising one is a deployment
 * decision and belongs in the environment.
 */

export const DEFAULT_SCRIPT_POOL_MAX = 3;

/** The pool size a CLI script should use. */
export function scriptPoolMax(explicit?: number): number {
  const candidates = [
    explicit,
    Number(process.env.SCRIPT_DATABASE_POOL_MAX),
    Number(process.env.DATABASE_POOL_MAX),
    DEFAULT_SCRIPT_POOL_MAX,
  ];
  for (const value of candidates) {
    if (Number.isInteger(value) && (value as number) > 0) return value as number;
  }
  return DEFAULT_SCRIPT_POOL_MAX;
}
