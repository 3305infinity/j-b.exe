import { NextResponse } from "next/server";

import { getPrisma } from "@/server/db";
import { recordView } from "@/server/engagement/store";
import { getViewer, looksAutomated, requestUserAgent } from "@/server/visitor";

export const dynamic = "force-dynamic";

/**
 * Count one detail-page view.
 *
 * ## What is and is not a view
 *
 * A view is somebody opening an opportunity's own page. It is explicitly not
 * a card render: the homepage shows two dozen cards per scroll and counting
 * those would turn the number into a measure of how often we drew a list.
 * So nothing on a card fires this; only the detail page does, once per
 * mount, and the client hook guards against React re-rendering it.
 *
 * ## Why refreshing does not inflate it
 *
 * Deduplication is a unique index on (opportunity, viewer, UTC day). The
 * insert is simply attempted and a constraint violation is read as "already
 * counted today" — see `engagement/store.ts` for why that ordering beats
 * reading first.
 *
 * ## Failure is not the reader's problem
 *
 * Every error path returns 200 with `counted: false`. Tracking is a
 * side-effect of reading a page and must never be able to stop somebody
 * reading it; a 500 here would surface as a broken detail page.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;

  try {
    const userAgent = await requestUserAgent();
    if (looksAutomated(userAgent)) {
      /*
       * Self-identified automated traffic. Not counted, and not an error —
       * crawlers should still get the page, they just do not move a number
       * that readers interpret as "how many people looked at this".
       */
      return NextResponse.json({ counted: false, views: null, reason: "automated" });
    }

    const viewer = await getViewer({ create: true });
    if (!viewer.viewerKey) {
      return NextResponse.json({ counted: false, views: null });
    }

    const db = getPrisma();
    const exists = await db.opportunity.findFirst({
      where: { id, publication: "PUBLISHED" },
      select: { id: true },
    });
    if (!exists) {
      return NextResponse.json({ counted: false, views: null }, { status: 404 });
    }

    const result = await recordView(viewer.viewerKey, id, db);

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
    return NextResponse.json({ counted: false, views: null });
  }
}
