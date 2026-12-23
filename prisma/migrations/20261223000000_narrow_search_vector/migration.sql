-- Narrow "Opportunity"."searchVector" to title, skills and location.
--
-- Written by hand, for the reason given in
-- 20261213000000_opportunity_intelligence: `prisma migrate dev` proposes
-- dropping this column outright because it is a generated tsvector that is
-- deliberately absent from schema.prisma.
--
-- ## Why
--
-- The column was GENERATED ALWAYS AS a tsvector over four weights, the
-- fourth of which was the whole of "descriptionText". A job description is
-- the largest text this database holds, so lexing every one of them into a
-- stored tsvector cost 103 MB in the column and 35 MB more in its GIN
-- index — about a seventh of the entire database, to index prose.
--
-- The project is over its storage allowance and every alternative had a
-- worse price. Deleting listings or user data was ruled out. Pruning the
-- genuinely redundant data — cached raw payloads, duplicated description
-- copies, audit logs — was done first and was not enough on its own.
--
-- ## What this costs
--
-- A search term that appears ONLY in the body of a description, and
-- nowhere in the title, skills or location, will no longer match. That is
-- a real loss and worth stating plainly.
--
-- It is softened by what remains. Weights A, B and C are kept, and the
-- extraction pipeline lifts technologies out of the prose into "skills"
-- (weight B) precisely so they are structured rather than searched for as
-- free text. The ILIKE fallbacks in catalog/search.ts on title and company
-- name are untouched. So the common cases — a role, a stack, a city, an
-- employer — all still match.
--
-- ## Mechanics
--
-- A generated column's expression cannot be altered in place, so it is
-- dropped and re-added. ADD COLUMN ... STORED rewrites the table, which is
-- also what reclaims the space; the index is recreated afterwards so it is
-- built once, against the final column, rather than maintained during the
-- rewrite.
--
-- This takes an ACCESS EXCLUSIVE lock on "Opportunity" for the duration.

ALTER TABLE "Opportunity" DROP COLUMN IF EXISTS "searchVector";

ALTER TABLE "Opportunity"
  ADD COLUMN "searchVector" tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, coalesce("title", '')), 'A') ||
    setweight(to_tsvector('english'::regconfig, coalesce(jb_join_text_array("skills"), '')), 'B') ||
    setweight(to_tsvector('english'::regconfig, coalesce("location", '')), 'C')
  ) STORED;

CREATE INDEX "Opportunity_searchVector_idx"
  ON "Opportunity" USING GIN ("searchVector");
