import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { getOrCreateSessionUser, getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";

/** Shape returned to the client. Never includes the session id. */
function toProfile(user: {
  id: string;
  name: string;
  email: string | null;
  headline: string | null;
  bio: string | null;
  location: string | null;
  college: string | null;
  gradYear: number | null;
  degree: string | null;
  branch: string | null;
  skills: string[];
  preferredTypes: string[];
  preferredModes: string[];
  minStipend: number;
  links: unknown;
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    headline: user.headline,
    bio: user.bio,
    location: user.location,
    college: user.college,
    // Null, not zero. An unknown graduation year must never satisfy a
    // stated batch requirement.
    gradYear: user.gradYear,
    degree: user.degree,
    branch: user.branch,
    skills: user.skills,
    preferredTypes: user.preferredTypes,
    preferredModes: user.preferredModes,
    minStipend: user.minStipend,
    links: Array.isArray(user.links) ? user.links : [],
  };
}

export async function GET() {
  const user = await getSessionUser();

  // No session yet: return an empty profile rather than creating a row.
  if (!user) {
    return NextResponse.json({
      profile: null,
      hasProfile: false,
    });
  }

  const row = await getPrisma().user.findUnique({ where: { id: user.id } });
  if (!row) return NextResponse.json({ profile: null, hasProfile: false });

  const profile = toProfile(row);

  return NextResponse.json({
    profile,
    hasProfile: Boolean(profile.name?.trim()),
  });
}

const STRING_FIELDS = [
  "name",
  "email",
  "headline",
  "bio",
  "location",
  "college",
  "degree",
  "branch",
] as const;

export async function PATCH(request: Request) {
  const body = await request.json().catch(() => ({}));
  const user = await getOrCreateSessionUser();

  const data: Record<string, unknown> = {};

  for (const field of STRING_FIELDS) {
    const value = (body as Record<string, unknown>)[field];
    if (typeof value === "string") {
      data[field] = value.trim().slice(0, 500) || null;
    }
  }
  // Name is non-nullable in the schema; an empty name is "" not null.
  if (typeof body.name === "string") data.name = body.name.trim().slice(0, 200);

  if (body.gradYear === null) {
    data.gradYear = null;
  } else if (typeof body.gradYear === "number" && Number.isInteger(body.gradYear)) {
    data.gradYear =
      body.gradYear >= 2000 && body.gradYear <= 2040 ? body.gradYear : null;
  }

  if (Array.isArray(body.skills)) {
    data.skills = body.skills
      .filter((s: unknown): s is string => typeof s === "string")
      .slice(0, 100);
  }
  if (Array.isArray(body.preferredTypes)) {
    data.preferredTypes = body.preferredTypes.filter(
      (s: unknown): s is string => typeof s === "string",
    );
  }
  if (Array.isArray(body.preferredModes)) {
    data.preferredModes = body.preferredModes.filter(
      (s: unknown): s is string => typeof s === "string",
    );
  }
  if (Array.isArray(body.links)) data.links = body.links;

  if (typeof body.minStipend === "number" && body.minStipend >= 0) {
    data.minStipend = Math.floor(body.minStipend);
  }

  const updated = await getPrisma().user.update({
    where: { id: user.id },
    // Prisma rejects an unknown enum string, so these are cast at the edge
    // after the filtering above.
    data: data as never,
  });

  const profile = toProfile(updated);
  return NextResponse.json({
    profile,
    hasProfile: Boolean(profile.name?.trim()),
  });
}

/** Clears the profile without deleting saved jobs or the tracker. */
export async function DELETE() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ cleared: true });

  await getPrisma().user.update({
    where: { id: user.id },
    data: {
      name: "",
      email: null,
      headline: null,
      bio: null,
      location: null,
      college: null,
      gradYear: null,
      degree: null,
      branch: null,
      skills: [],
      preferredTypes: [],
      preferredModes: [],
      minStipend: 0,
      links: [],
    },
  });

  return NextResponse.json({ cleared: true });
}
