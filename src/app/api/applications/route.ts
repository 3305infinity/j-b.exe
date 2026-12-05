import { NextResponse } from "next/server";

import { STAGE_VALUES } from "@/lib/taxonomy";
import { createCatalog } from "@/server/catalog";
import { getPrisma } from "@/server/db";
import { getOrCreateSessionUser, getSessionUser } from "@/server/session";
import { toDbStage, toUiStage } from "@/server/stages";

export const dynamic = "force-dynamic";

/** The visitor's tracked applications, with the job attached. */
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ items: [], total: 0 });

  const rows = await getPrisma().application.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: "desc" },
  });

  const catalog = await createCatalog();
  const items = [];

  for (const row of rows) {
    const job = await catalog.getById(row.opportunityId);
    if (!job) continue;

    items.push({
      id: row.id,
      opportunityId: row.opportunityId,
      stage: toUiStage(row.stage),
      note: row.note,
      link: row.link,
      appliedAt: row.appliedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      job: {
        id: job.id,
        title: job.title,
        company: job.companyName,
        companyMark: job.companyMark,
        type: job.type,
        location: job.location,
        deadline: job.deadline,
        applicationUrl: job.applicationUrl,
        intelligenceStatus: job.intelligenceStatus,
      },
    });
  }

  return NextResponse.json({ items, total: items.length });
}

/**
 * Adds a job to the tracker.
 *
 * Only ever reached from an explicit "track this" action. Clicking Apply does
 * NOT call this: opening an application form is not the same as having
 * applied, and recording it would make the user's own board lie to them.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const opportunityId = String(body.opportunityId ?? "");
  const stage = String(body.stage ?? "interested");

  if (!opportunityId) {
    return NextResponse.json(
      { error: "opportunityId is required" },
      { status: 400 },
    );
  }
  if (!STAGE_VALUES.includes(stage as never)) {
    return NextResponse.json({ error: `Unknown stage "${stage}"` }, { status: 400 });
  }

  const catalog = await createCatalog();
  if (!(await catalog.getById(opportunityId))) {
    return NextResponse.json(
      { error: "That opportunity is not in the catalog" },
      { status: 404 },
    );
  }

  const user = await getOrCreateSessionUser();
  const db = getPrisma();

  const existing = await db.application.findUnique({
    where: { userId_opportunityId: { userId: user.id, opportunityId } },
  });

  if (existing) {
    return NextResponse.json({
      id: existing.id,
      stage: toUiStage(existing.stage),
      alreadyTracked: true,
    });
  }

  const created = await db.application.create({
    data: {
      userId: user.id,
      opportunityId,
      stage: toDbStage(stage) as never,
      note: typeof body.note === "string" ? body.note.slice(0, 2000) : "",
      link: typeof body.link === "string" ? body.link.slice(0, 500) : null,
      // Only stamped when the user says they actually applied.
      appliedAt: stage === "applied" ? new Date() : null,
    },
  });

  return NextResponse.json({
    id: created.id,
    stage,
    alreadyTracked: false,
  });
}

/**
 * Empties the board. Requires `?all=true`.
 *
 * Deliberately explicit: this destroys the user's own record of where they
 * applied, which nothing else can reconstruct, so it must never be the
 * fallback behaviour of a malformed request.
 */
export async function DELETE(request: Request) {
  if (new URL(request.url).searchParams.get("all") !== "true") {
    return NextResponse.json(
      { error: "Pass ?all=true to clear the board" },
      { status: 400 },
    );
  }

  const user = await getSessionUser();
  if (!user) return NextResponse.json({ cleared: 0 });

  const { count } = await getPrisma().application.deleteMany({
    where: { userId: user.id },
  });

  return NextResponse.json({ cleared: count });
}
