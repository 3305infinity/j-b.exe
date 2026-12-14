import { NextResponse } from "next/server";

import {
  OPPORTUNITY_TYPES,
  PUBLICATION_STATES,
  createOpportunity,
  listForAdmin,
  parseInput,
  type OpportunityTypeValue,
  type PublicationStateValue,
} from "@/server/admin/opportunities";
import { enforceRateLimit } from "@/server/net/rate-limit";
import { requireAdmin } from "@/server/session";

export const dynamic = "force-dynamic";

/**
 * The admin catalogue: list and create.
 *
 * Every response here may contain drafts and private columns, so the guard
 * is the first statement in both handlers and there is no unauthenticated
 * path to any of it.
 */

function pick<T extends string>(
  value: string | null,
  allowed: readonly T[],
): T | null {
  return value && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

export async function GET(request: Request) {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const params = new URL(request.url).searchParams;

  const page = await listForAdmin({
    q: params.get("q"),
    publication: pick<PublicationStateValue>(
      params.get("publication"),
      PUBLICATION_STATES,
    ),
    type: pick<OpportunityTypeValue>(params.get("type"), OPPORTUNITY_TYPES),
    // Defaults to admin-authored rows only. The console is for listings we
    // own; the 12,000 ingested ones have their own screens and are not
    // editable here.
    adminOnly: params.get("scope") !== "all",
    limit: Number(params.get("limit") ?? 25),
    offset: Number(params.get("offset") ?? 0),
  });

  return NextResponse.json(page);
}

export async function POST(request: Request) {
  const guard = await requireAdmin();
  if (!guard.ok) return guard.response;

  const limited = await enforceRateLimit("admin:write", guard.user.id);
  if (limited) return limited;

  const parsed = parseInput(await request.json().catch(() => null));
  if (!parsed.ok) {
    return NextResponse.json(
      { error: "Some fields need attention", errors: parsed.errors },
      { status: 422 },
    );
  }

  const created = await createOpportunity(parsed.value, guard.user.id);
  return NextResponse.json(created, { status: 201 });
}
