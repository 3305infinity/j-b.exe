import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireUser } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * The signed-in user's profile.
 *
 * Validation is entirely server-side. The client form is a convenience; this
 * handler assumes nothing it sends is trustworthy, bounds every string,
 * rejects values outside each field's real range, and ignores anything it
 * does not recognise — including `email`, `emailVerified` and `id`, which
 * only the auth layer may change.
 *
 * Unknown stays null throughout. A missing CGPA is not 0.0, and a missing
 * graduation year is not "any year": the eligibility engine reads these and
 * must be able to tell "does not qualify" from "we cannot tell yet".
 */

const OPPORTUNITY_TYPES = new Set([
  "INTERNSHIP",
  "FULL_TIME",
  "PART_TIME",
  "HACKATHON",
  "BUILDATHON",
  "COMPETITION",
  "SCHOLARSHIP",
  "FELLOWSHIP",
  "RESEARCH",
  "PROGRAM",
]);

const WORK_MODES = new Set(["REMOTE", "HYBRID", "ONSITE", "UNKNOWN"]);

const ROLE_CATEGORIES = new Set([
  "ENGINEERING",
  "DATA",
  "DESIGN",
  "PRODUCT",
  "RESEARCH",
  "BUSINESS",
  "OTHER",
]);

type ProfileRow = {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
  headline: string | null;
  bio: string | null;
  location: string | null;
  college: string | null;
  gradYear: number | null;
  degree: string | null;
  branch: string | null;
  cgpa: number | null;
  backlogs: number | null;
  skills: string[];
  preferredTypes: string[];
  preferredModes: string[];
  preferredRoles: string[];
  preferredLocations: string[];
  minStipend: number;
  expectedStipend: number | null;
  onboardedAt: Date | null;
  links: unknown;
};

/** The shape returned to the client. Never includes credentials. */
function toProfile(user: ProfileRow) {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    name: user.name,
    headline: user.headline,
    bio: user.bio,
    location: user.location,
    college: user.college,
    gradYear: user.gradYear,
    degree: user.degree,
    branch: user.branch,
    cgpa: user.cgpa,
    backlogs: user.backlogs,
    skills: user.skills,
    preferredTypes: user.preferredTypes,
    preferredModes: user.preferredModes,
    preferredRoles: user.preferredRoles,
    preferredLocations: user.preferredLocations,
    minStipend: user.minStipend,
    expectedStipend: user.expectedStipend,
    onboardedAt: user.onboardedAt?.toISOString() ?? null,
    links: Array.isArray(user.links) ? user.links : [],
  };
}

export async function GET() {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const row = await getPrisma().user.findUnique({
    where: { id: guard.user.id },
  });

  if (!row) {
    // The session points at a user that no longer exists.
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  const profile = toProfile(row as ProfileRow);

  return NextResponse.json({
    profile,
    hasProfile: Boolean(profile.name.trim()),
    /** Drives whether the onboarding flow is offered. Never a gate. */
    needsOnboarding: profile.onboardedAt === null,
  });
}

/* -------------------------------------------------------------------------- */
/*                                 Validation                                 */
/* -------------------------------------------------------------------------- */

/** Trimmed and bounded, or null when blank. Never an empty string. */
function text(value: unknown, max: number): string | null | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed === "" ? null : trimmed;
}

/** An integer inside a stated range, or null. Rejects NaN and Infinity. */
function boundedInt(
  value: unknown,
  min: number,
  max: number,
): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const n = Math.floor(value);
  return n >= min && n <= max ? n : null;
}

function boundedFloat(
  value: unknown,
  min: number,
  max: number,
): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value >= min && value <= max ? value : null;
}

/** Strings from an allowed set, de-duplicated and capped. */
function enumList(
  value: unknown,
  allowed: Set<string>,
  max = 20,
): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && allowed.has(item)) seen.add(item);
    if (seen.size >= max) break;
  }
  return [...seen];
}

/** Free-text list, trimmed, de-duplicated and capped. */
function stringList(value: unknown, maxItems: number, maxLen: number) {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (trimmed) seen.add(trimmed);
    if (seen.size >= maxItems) break;
  }
  return [...seen];
}

/** `[{label, url}]` with http(s) URLs only — no `javascript:` links. */
function links(value: unknown) {
  if (!Array.isArray(value)) return undefined;

  const out: { label: string; url: string }[] = [];
  for (const item of value.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const label = String((item as { label?: unknown }).label ?? "")
      .trim()
      .slice(0, 60);
    const url = String((item as { url?: unknown }).url ?? "")
      .trim()
      .slice(0, 500);
    if (!url) continue;
    if (!/^https?:\/\//i.test(url)) continue;
    out.push({ label, url });
  }
  return out;
}

export async function PATCH(request: Request) {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  const body = (await request.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;

  const data: Record<string, unknown> = {};
  const assign = <T,>(key: string, value: T | undefined) => {
    if (value !== undefined) data[key] = value;
  };

  // Name is non-nullable in the schema; blank means "" rather than null.
  if (typeof body.name === "string") {
    data.name = body.name.trim().slice(0, 200);
  }

  assign("headline", text(body.headline, 160));
  assign("bio", text(body.bio, 2000));
  assign("location", text(body.location, 120));
  assign("college", text(body.college, 200));
  assign("degree", text(body.degree, 60));
  assign("branch", text(body.branch, 60));

  // The onboarding form offers 2026–2030; the column accepts a wider range
  // so an older graduate editing their profile later is not rejected.
  assign("gradYear", boundedInt(body.gradYear, 2000, 2040));
  assign("cgpa", boundedFloat(body.cgpa, 0, 10));
  assign("backlogs", boundedInt(body.backlogs, 0, 50));
  assign("minStipend", boundedInt(body.minStipend, 0, 10_000_000) ?? undefined);
  assign("expectedStipend", boundedInt(body.expectedStipend, 0, 10_000_000));

  assign("skills", stringList(body.skills, 100, 60));
  assign("preferredLocations", stringList(body.preferredLocations, 20, 120));
  assign("preferredTypes", enumList(body.preferredTypes, OPPORTUNITY_TYPES));
  assign("preferredModes", enumList(body.preferredModes, WORK_MODES));
  assign("preferredRoles", enumList(body.preferredRoles, ROLE_CATEGORIES));
  assign("links", links(body.links));

  // Onboarding can only ever be marked done, never undone by a stray false.
  if (body.completeOnboarding === true) {
    data.onboardedAt = new Date();
  }

  const updated = await getPrisma().user.update({
    where: { id: guard.user.id },
    data: data as never,
  });

  const profile = toProfile(updated as ProfileRow);

  return NextResponse.json({
    profile,
    hasProfile: Boolean(profile.name.trim()),
    needsOnboarding: profile.onboardedAt === null,
  });
}

/**
 * Clears the profile without deleting the account, saved jobs or the board.
 *
 * Email, password and verification state are untouched: this is "empty my
 * details", not "delete my account".
 */
export async function DELETE() {
  const guard = await requireUser();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("user:write", guard.user.id);
  if (limited) return limited;

  await getPrisma().user.update({
    where: { id: guard.user.id },
    data: {
      headline: null,
      bio: null,
      location: null,
      college: null,
      gradYear: null,
      degree: null,
      branch: null,
      cgpa: null,
      backlogs: null,
      skills: [],
      preferredTypes: [],
      preferredModes: [],
      preferredRoles: [],
      preferredLocations: [],
      minStipend: 0,
      expectedStipend: null,
      links: [],
      onboardedAt: null,
    },
  });

  return NextResponse.json({ cleared: true });
}
