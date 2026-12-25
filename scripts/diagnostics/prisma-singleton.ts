/**
 * Does `getPrisma()` hand back the same client every time?
 *
 *     npx tsx --conditions=react-server scripts/diagnostics/prisma-singleton.ts
 *     NODE_ENV=production npx tsx --conditions=react-server \
 *       scripts/diagnostics/prisma-singleton.ts
 *
 * Gate 11.1 found that it did not: the cache on `globalThis` was written
 * only when `NODE_ENV !== "production"`, so in a production build every
 * one of the 77 call sites built its own client and its own pool. The
 * symptom was 43 Postgres connections for a single request.
 *
 * Identity is the thing to assert, and it is cheap to assert honestly:
 * `===` on the returned references, plus a count of how many distinct
 * objects a hundred calls produce. Both environments are checked,
 * because the defect was visible in exactly one of them and a test that
 * only runs the default would have passed throughout.
 *
 * It also opens one real connection at the end, to show the client the
 * cache hands back is a working one and not just a shared reference.
 *
 * Read-only: one `SELECT 1`.
 */
import "dotenv/config";
import { getPrisma } from "@/server/db";

let failures = 0;

function check(label: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  console.log(`NODE_ENV = ${process.env.NODE_ENV ?? "(unset)"}`);
  console.log("=".repeat(68));

  const first = getPrisma();
  const second = getPrisma();
  check("two calls return the same reference", first === second);

  const many = Array.from({ length: 100 }, () => getPrisma());
  const distinct = new Set(many).size;
  check(
    "a hundred calls produce exactly one client",
    distinct === 1,
    `${distinct} distinct object(s)`,
  );
  check("and that client is the first one", many[0] === first);

  /*
   * The cache lives on `globalThis`, not in module scope, so a second
   * import of the module in the same process still finds it. That is the
   * property that matters in a Next build, where route chunks can each
   * carry their own instance of a shared module.
   */
  const reimported = (await import("@/server/db")).getPrisma();
  check("a re-import of the module finds the same client", reimported === first);

  const onGlobal = (globalThis as unknown as { prisma?: unknown }).prisma;
  check(
    "the client is cached on globalThis",
    onGlobal === first,
    onGlobal ? "present" : "absent — nothing was cached",
  );

  const rows = await first.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`;
  check("the cached client actually queries", rows?.[0]?.ok === 1);

  await first.$disconnect();
  console.log("=".repeat(68));
  console.log(failures === 0 ? "all checks passed" : `${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("\nprobe failed:", error);
  process.exit(2);
});
