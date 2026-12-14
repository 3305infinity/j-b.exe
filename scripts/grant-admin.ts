/**
 * Grant or revoke administrator access, from a terminal.
 *
 *     npm run grant-admin -- you@example.com
 *     npm run grant-admin -- you@example.com --revoke
 *     npm run grant-admin -- --list
 *
 * ## Why this is a script and not a page
 *
 * The first administrator is a bootstrapping problem: there is nobody to
 * approve the promotion yet. Every web-shaped answer to that — a setup
 * wizard, a one-time registration route, a secret URL, an "if no admins
 * exist, let the next signup be one" check — leaves a door in the
 * deployed app that is only as shut as the condition guarding it, and
 * those conditions are what get misread. A race between two signups, a
 * cached "no admins yet", a route someone forgets to delete.
 *
 * So there is no door. The only thing that can write `User.role` is a
 * process holding DATABASE_URL, which means a person at a shell with the
 * production credentials. Someone who already has that can read every
 * table anyway — promoting an account grants them nothing they did not
 * already have, which is exactly the property a bootstrap wants.
 *
 * The account must already exist: sign up through the normal form first,
 * then promote that address. This script never creates users and never
 * touches passwords.
 */

// Loads DATABASE_URL before anything reads it.
import "dotenv/config";

import { getPrisma } from "../src/server/db";

const prisma = getPrisma();

/** Pretty one-line summary of an account. Never prints secrets. */
function describe(user: { email: string; name: string; role: string }): string {
  const name = user.name?.trim();
  return `${user.email}${name ? ` (${name})` : ""} — ${user.role}`;
}

async function list(): Promise<void> {
  const admins = await prisma.user.findMany({
    where: { role: "ADMIN" },
    select: { email: true, name: true, role: true },
    orderBy: { email: "asc" },
  });

  if (admins.length === 0) {
    console.log("No administrators yet.");
    console.log("Grant one with: npm run grant-admin -- you@example.com");
    return;
  }

  console.log(`${admins.length} administrator${admins.length === 1 ? "" : "s"}:`);
  for (const admin of admins) console.log(`  ${describe(admin)}`);
}

async function setRole(email: string, role: "ADMIN" | "USER"): Promise<number> {
  /*
   * Emails are matched case-insensitively. Better Auth stores what the
   * user typed, so an account created as "Nishtha@example.com" would not
   * be found by a lowercase argument, and the failure would look like
   * "no such account" rather than "you typed it differently".
   */
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, email: true, name: true, role: true },
  });

  if (!user) {
    console.error(`No account with the email ${email}.`);
    console.error(
      "Sign up through the site first — this script promotes existing accounts, it does not create them.",
    );
    return 1;
  }

  if (user.role === role) {
    console.log(`Already ${role}: ${describe(user)}`);
    console.log("Nothing to do.");
    return 0;
  }

  if (role === "USER") {
    /*
     * Refuse to remove the last administrator. Locking everyone out is
     * recoverable only by coming back to this script, but a deployment
     * where nobody remembers it exists is a deployment with no admin.
     */
    const admins = await prisma.user.count({ where: { role: "ADMIN" } });
    if (admins <= 1) {
      console.error(
        `${user.email} is the only administrator. Promote someone else before revoking this one.`,
      );
      return 1;
    }
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { role },
    select: { email: true, name: true, role: true },
  });

  console.log(role === "ADMIN" ? "Granted." : "Revoked.");
  console.log(`  ${describe(updated)}`);
  console.log(
    role === "ADMIN"
      ? "Sign in and open /admin. Existing sessions pick this up on their next request — no need to sign out."
      : "Takes effect on their next request; the role is read from the database, not the session token.",
  );
  return 0;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const revoke = args.includes("--revoke");
  const wantsList = args.includes("--list");
  const email = args.find((arg) => !arg.startsWith("--"));

  if (wantsList) {
    await list();
    return;
  }

  if (!email) {
    console.error("Usage: npm run grant-admin -- <email> [--revoke]");
    console.error("       npm run grant-admin -- --list");
    process.exitCode = 1;
    return;
  }

  process.exitCode = await setRole(email, revoke ? "USER" : "ADMIN");
}

main()
  .catch((error: unknown) => {
    // The message only; a stack here tends to carry the connection string.
    console.error(
      `Failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
