import { createCatalog } from "@/server/catalog";
import { getPrisma } from "@/server/db";
import { privateJson } from "@/server/http/cache";
import { getSessionUser } from "@/server/session";
import { toUiStage } from "@/server/stages";

export const dynamic = "force-dynamic";

/**
 * Dashboard and insights figures.
 *
 * Every number here is counted from real rows. There are no illustrative
 * values, no streaks and no match percentages — if there is nothing to
 * count, the figure is zero and the UI says so.
 */
export async function GET() {
  const catalog = await createCatalog();
  const user = await getSessionUser();

  const catalogStats = await catalog.stats();

  /*
   * Private on both branches, including this anonymous one.
   *
   * The body differs by session, and a shared cache keys on the URL
   * alone: caching the anonymous response would serve `user: null` to
   * someone who is signed in, and caching the authenticated one would
   * publish their saved count, application stages and offer count to
   * every visitor. The public catalogue totals in here are also served
   * by `/api/sources`, which is cached — so nothing is lost by marking
   * the whole of this route private.
   */
  if (!user) {
    return privateJson({
      catalog: {
        total: catalogStats.total,
        byType: catalogStats.byType,
        extracted: catalogStats.extracted,
        companies: catalogStats.companies,
      },
      user: null,
    });
  }

  const db = getPrisma();

  const [savedCount, applications] = await Promise.all([
    db.savedOpportunity.count({ where: { userId: user.id } }),
    db.application.findMany({
      where: { userId: user.id },
      select: {
        stage: true,
        appliedAt: true,
        createdAt: true,
        opportunity: { select: { type: true } },
      },
    }),
  ]);

  const byStage: Record<string, number> = {};
  const byType: Record<string, number> = {};

  for (const app of applications) {
    const stage = toUiStage(app.stage);
    byStage[stage] = (byStage[stage] ?? 0) + 1;
    const type = app.opportunity.type;
    byType[type] = (byType[type] ?? 0) + 1;
  }

  const submitted =
    (byStage.applied ?? 0) +
    (byStage.assessment ?? 0) +
    (byStage.interview ?? 0) +
    (byStage.offer ?? 0) +
    (byStage.rejected ?? 0);

  const advanced =
    (byStage.assessment ?? 0) + (byStage.interview ?? 0) + (byStage.offer ?? 0);

  return privateJson({
    catalog: {
      total: catalogStats.total,
      byType: catalogStats.byType,
      extracted: catalogStats.extracted,
      companies: catalogStats.companies,
    },
    user: {
      saved: savedCount,
      tracked: applications.length,
      byStage,
      byType,
      submitted,
      advanced,
      /**
       * Null rather than 0% when nothing has been submitted — a rate with no
       * denominator is not a rate, and showing 0% would read as rejection.
       */
      responseRate:
        submitted > 0 ? Math.round((advanced / submitted) * 100) : null,
      offers: byStage.offer ?? 0,
    },
  });
}
