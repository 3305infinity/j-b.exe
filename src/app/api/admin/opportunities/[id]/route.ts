import { NextResponse } from "next/server";

import {
  PUBLICATION_STATES,
  deleteOpportunity,
  getForAdmin,
  parseInput,
  setPublication,
  updateOpportunity,
  type PublicationStateValue,
} from "@/server/admin/opportunities";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireAdmin } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * One admin listing: read, edit, change state, delete.
 *
 * PATCH does double duty. A body with only `{ publication }` is a state
 * change — publish, unpublish, archive — and a body with the form fields
 * is a full edit. Keeping them on one route means the table's buttons and
 * the edit form do not need different permissions or different error
 * handling, and a state change stays a single small request rather than a
 * read-modify-write that could clobber a concurrent edit.
 */

type Context = { params: Promise<{ id: string }> };

const NOT_FOUND = NextResponse.json(
  { error: "No such listing", code: "NOT_FOUND" },
  { status: 404 },
);

export async function GET(_request: Request, { params }: Context) {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const row = await getForAdmin((await params).id);
  if (!row) return NOT_FOUND;
  return NextResponse.json(row);
}

export async function PATCH(request: Request, { params }: Context) {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:write", guard.user.id);
  if (limited) return limited;

  const { id } = await params;
  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (!body) {
    return NextResponse.json({ error: "Expected a JSON body" }, { status: 400 });
  }

  // State-change-only shape: `{ publication: "PUBLISHED" }` and nothing else.
  const keys = Object.keys(body);
  if (keys.length === 1 && keys[0] === "publication") {
    const state = body.publication;
    if (
      typeof state !== "string" ||
      !(PUBLICATION_STATES as readonly string[]).includes(state)
    ) {
      return NextResponse.json(
        { error: "Unknown publication state" },
        { status: 422 },
      );
    }
    const moved = await setPublication(
      id,
      state as PublicationStateValue,
      guard.user.id,
    );
    if (!moved) return NOT_FOUND;
    return NextResponse.json({ id, publication: state });
  }

  const parsed = parseInput(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: "Some fields need attention", errors: parsed.errors },
      { status: 422 },
    );
  }

  const updated = await updateOpportunity(id, parsed.value, guard.user.id);
  if (!updated) return NOT_FOUND;
  return NextResponse.json(updated);
}

export async function DELETE(_request: Request, { params }: Context) {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:write", guard.user.id);
  if (limited) return limited;

  const result = await deleteOpportunity((await params).id);

  if (result.ok) return NextResponse.json({ deleted: true });
  if (result.reason === "not-found") return NOT_FOUND;

  return NextResponse.json(
    {
      error:
        "This listing came from a source, so deleting it would only bring it back on the next sync. Archive it instead.",
      code: "NOT_ADMIN_MANAGED",
    },
    { status: 409 },
  );
}
