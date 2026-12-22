import { toCard } from "@/server/catalog/card";
import { privateJson } from "@/server/http/cache";
import { PrismaCatalogRepository } from "@/server/catalog/prisma-catalog";
import { getPrisma } from "@/server/db";
import type { ViewerIdentity } from "@/server/engagement/store";
import { getHighlightSections } from "@/server/highlights/sections";
import { getViewer } from "@/server/visitor";

export const dynamic = "force-dynamic";

/**
 * The highlight shelves, for the landing page and for Explore.
 *
 * Both surfaces read this one endpoint so the two can never disagree about
 * what is featured. `?preview=1` trims each shelf for the landing page,
 * which shows a read-only taste of the catalogue rather than the full
 * interactive set.
 *
 * Each shelf carries its `because` line — the rule that selected it — and
 * each card carries the labels the evidence supported plus its engagement
 * counts. A shelf whose selection criteria a reader cannot see is
 * indistinguishable from an advertisement, which is the thing this feature
 * must not become.
 */

/** Cards per shelf in the landing-page preview. */
const PREVIEW_SIZE = 3;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const preview = url.searchParams.get("preview") === "1";

  // Read-only: looking at a shelf never mints a visitor cookie.
  const viewer = await getViewer({ create: false });
  const identity: ViewerIdentity | null = viewer.user
    ? { kind: "user", userId: viewer.user.id, viewerKey: viewer.viewerKey! }
    : viewer.anonId
      ? { kind: "anon", anonId: viewer.anonId, viewerKey: viewer.viewerKey! }
      : null;

  const db = getPrisma();

  try {
    const sections = await getHighlightSections(identity, db);

    /*
     * Hydrate every card in the whole response with one catalogue read
     * rather than one per shelf. The shelves overlap by construction (they
     * do not, after deduplication) but the single read is still the right
     * shape: four queries for four shelves is three more round trips than
     * this needs against a fifteen-connection pooler.
     */
    const ids = [...new Set(sections.flatMap((s) => s.items.map((i) => i.opportunityId)))];
    const catalog = new PrismaCatalogRepository(db);
    const jobs = await catalog.getManyByIds(ids);
    const jobById = new Map(jobs.map((j) => [j.id, j]));

    const payload = sections.map((section) => ({
      id: section.id,
      title: section.title,
      because: section.because,
      href: section.href,
      items: section.items
        .slice(0, preview ? PREVIEW_SIZE : undefined)
        .map((item) => {
          const job = jobById.get(item.opportunityId);
          if (!job) return null;
          return {
            ...toCard(job),
            highlight: {
              score: item.score,
              labels: item.labels,
            },
            engagement: item.engagement,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    }));

    /*
     * NOT publicly cacheable, despite looking like catalogue data.
     *
     * `getHighlightSections` takes the viewer identity and shapes the
     * shelves around it, so two readers get different bodies from the
     * same URL. A shared cache keys on the URL alone — the first
     * reader's shelves would be served to everyone behind them.
     * `Vary: Cookie` would be correct and useless: the visitor cookie is
     * per-browser, so it would produce a cache entry per reader and no
     * hits at all.
     */
    return privateJson({
      sections: payload.filter((s) => s.items.length > 0),
    });
  } catch (error) {
    /*
     * A failed shelf must not take down the page it sits on. Explore's own
     * feed and filters are served by a different endpoint and keep working;
     * the client renders nothing where the shelves would have been.
     */
    console.error("highlights failed", error);
    /*
     * Deliberately NOT publicJson. This path answers 200 with an empty
     * body so the page degrades rather than breaks — and a 200 is exactly
     * what a CDN is happy to keep. Caching it would pin the degraded
     * version of the landing page in front of every visitor for the full
     * stale-while-revalidate window, long after the database recovered.
     */
    return privateJson({ sections: [], error: "unavailable" }, { status: 200 });
  }
}
