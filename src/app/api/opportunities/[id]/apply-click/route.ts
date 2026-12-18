import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { recordApplyClick } from "@/server/engagement/store";
import { getViewer, looksAutomated, requestUserAgent } from "@/server/visitor";

export const dynamic = "force-dynamic";

/**
 * Record that somebody followed the Apply link out to the employer.
 *
 * ## This is not an application, and the product never says it is
 *
 * Opening an employer's form proves intent and nothing more — people read
 * the requirements and close the tab constantly. So this number is stored,
 * counted and displayed separately from confirmed applications, which come
 * from the user coming back and saying they applied (`Application.appliedAt`,
 * set by the existing tracker). The UI labels them "apply clicks" and
 * "applied" respectively and never conflates the two.
 *
 * One row per viewer per opportunity: clicking Apply five times is one
 * click-through. Later clicks move `lastAt` and leave the counter alone.
 *
 * Like view tracking, every failure path returns 200. The user is on their
 * way to an employer's site and a tracking error must not interrupt that.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;

  try {
    const userAgent = await requestUserAgent();
    if (looksAutomated(userAgent)) {
      return NextResponse.json({ counted: false, applyClicks: null, reason: "automated" });
    }

    const viewer = await getViewer({ create: true });
    if (!viewer.viewerKey) {
      return NextResponse.json({ counted: false, applyClicks: null });
    }

    const db = getPrisma();
    const exists = await db.opportunity.findFirst({
      where: { id, publication: "PUBLISHED" },
      select: { id: true },
    });
    if (!exists) {
      return NextResponse.json({ counted: false, applyClicks: null }, { status: 404 });
    }

    const result = await recordApplyClick(viewer.viewerKey, id, db);

    const response = NextResponse.json(result);
    if (viewer.issue) {
      response.cookies.set({
        name: viewer.issue.name,
        value: viewer.issue.value,
        maxAge: viewer.issue.maxAge,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
      });
    }
    return response;
  } catch {
    return NextResponse.json({ counted: false, applyClicks: null });
  }
}
