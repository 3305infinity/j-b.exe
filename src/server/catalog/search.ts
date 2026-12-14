import "server-only";

import type { PrismaClient } from "@prisma/client";

/**
 * Free-text search, resolved to a ranked list of ids.
 *
 * Runs as its own query rather than inside the main `where` clause, because
 * Prisma cannot express a `tsvector @@ tsquery` match. Resolving ids first
 * keeps every other filter — stipend, batch, deadline, skills — in the one
 * place they are already written and tested, instead of forcing the whole
 * search path into hand-written SQL that would drift from it.
 *
 * Two things are matched:
 *
 *  - the generated `searchVector`, covering title, skills, location and the
 *    description, weighted in that order
 *  - the company name, which lives on another table and so cannot be in a
 *    generated column; it gets a flat rank boost instead
 *
 * `websearch_to_tsquery` is used rather than `plainto_tsquery` because it is
 * the one that behaves the way a search box looks like it should: quoted
 * phrases, `or`, and `-exclusion` all work.
 */

/**
 * How many ids a single search resolves.
 *
 * A deliberate ceiling. Beyond this the result set stops being something a
 * person reads and starts being something they filter, and holding tens of
 * thousands of ids in memory to pass back into Prisma would be the wrong
 * trade. Callers surface this as "showing the best N matches", never as a
 * total.
 */
export const SEARCH_ID_LIMIT = 1000;

export interface SearchMatches {
  /** Ids in descending relevance order. */
  ids: string[];
  /** Rank per id, so callers can re-sort after Prisma loses the order. */
  rankById: Map<string, number>;
  /** True when the ceiling above was reached. */
  truncated: boolean;
}

export const EMPTY_MATCHES: SearchMatches = {
  ids: [],
  rankById: new Map(),
  truncated: false,
};

/**
 * Resolves a query to ranked ids.
 *
 * Returns `null` when the query contains nothing searchable — all
 * punctuation, or only stopwords like "the" — so the caller can fall back to
 * a plain substring match rather than showing zero results for a query the
 * user can see words in.
 */
export async function searchIds(
  db: PrismaClient,
  query: string,
): Promise<SearchMatches | null> {
  const trimmed = query.trim();
  if (!trimmed) return null;

  // `websearch_to_tsquery` never throws on malformed input, but it can
  // produce an empty query — which would match nothing at all.
  const [{ empty }] = await db.$queryRaw<{ empty: boolean }[]>`
    SELECT websearch_to_tsquery('english', ${trimmed})::text = '' AS empty
  `;
  if (empty) return null;

  const like = `%${trimmed}%`;

  /*
   * Ranked in the order a reader expects: title, then company, then the
   * rest of the vector (skills, location, description).
   *
   * `ts_rank` alone did not give that. It returns values in roughly the
   * 0.0–0.3 band, so the flat +0.5 a company match used to add swamped
   * it — searching "stripe" put every job *at* Stripe above a job
   * literally titled "Stripe Integration Engineer". The bands below are
   * spaced an order of magnitude apart so each tier dominates the one
   * under it rather than competing with it:
   *
   *   2.0  the title is exactly the query
   *   1.0  the title contains the query
   *   0.5  the company name contains it
   *   0.0  matched only through the vector — skills, location, body text
   *
   * `ts_rank` still orders within a tier, which is what sorts two
   * description-only matches sensibly.
   *
   * The tie-break ends on `o.id` so the order is total. Without it two
   * rows sharing a rank and a date could come back in either order
   * between requests, which makes page 2 of a paginated search drop or
   * repeat a row for no visible reason.
   */
  const rows = await db.$queryRaw<{ id: string; rank: number }[]>`
    SELECT
      o.id,
      ts_rank(o."searchVector", q)
        + CASE WHEN o.title ILIKE ${trimmed} THEN 2.0 ELSE 0 END
        + CASE WHEN o.title ILIKE ${like} THEN 1.0 ELSE 0 END
        + CASE WHEN c.name ILIKE ${like} THEN 0.5 ELSE 0 END AS rank
    FROM "Opportunity" o
    JOIN "Company" c ON c.id = o."companyId",
         websearch_to_tsquery('english', ${trimmed}) q
    WHERE o."publication" = 'PUBLISHED'
      AND (o."searchVector" @@ q
       OR c.name ILIKE ${like}
       OR o.title ILIKE ${like})
    ORDER BY rank DESC, o."postedAt" DESC NULLS LAST, o.id
    LIMIT ${SEARCH_ID_LIMIT}
  `;

  const rankById = new Map<string, number>();
  for (const row of rows) rankById.set(row.id, Number(row.rank));

  return {
    ids: rows.map((r) => r.id),
    rankById,
    truncated: rows.length >= SEARCH_ID_LIMIT,
  };
}
