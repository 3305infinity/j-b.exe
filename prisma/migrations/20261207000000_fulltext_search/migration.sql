-- Full-text search over the fields people actually type.
--
-- A generated column rather than a trigger: Postgres keeps it in step with
-- the row automatically, so there is no way for ingestion to update a
-- description and leave the index describing the old one.
--
-- Weights, highest first:
--   A  title            — what someone is usually searching for
--   B  skills           — the other common entry point
--   C  location
--   D  description      — matches here are real but much weaker
--
-- Company name is deliberately absent: it lives on another table and a
-- generated column cannot reach across one. It is matched separately in the
-- query and given its own rank boost.

-- `array_to_string` is marked STABLE because, for arrays of arbitrary type,
-- element-to-text conversion can depend on run-time settings. For `text[]`
-- no conversion happens at all, so this specialised wrapper is genuinely
-- immutable — which is what a generated column requires.
CREATE OR REPLACE FUNCTION jb_join_text_array(text[])
  RETURNS text
  LANGUAGE sql
  IMMUTABLE
  PARALLEL SAFE
  RETURNS NULL ON NULL INPUT
AS $$ SELECT array_to_string($1, ' ') $$;

-- The regconfig must be an explicit cast: the one-argument form of
-- to_tsvector reads a session setting and is therefore only STABLE.
ALTER TABLE "Opportunity"
  ADD COLUMN "searchVector" tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english'::regconfig, coalesce("title", '')), 'A') ||
    setweight(to_tsvector('english'::regconfig, coalesce(jb_join_text_array("skills"), '')), 'B') ||
    setweight(to_tsvector('english'::regconfig, coalesce("location", '')), 'C') ||
    setweight(to_tsvector('english'::regconfig, coalesce("descriptionText", '')), 'D')
  ) STORED;

CREATE INDEX "Opportunity_searchVector_idx"
  ON "Opportunity" USING GIN ("searchVector");

-- Company name matching uses ILIKE '%…%', which no btree index can serve.
-- A trigram index makes it an index scan instead of a sequential one.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "Company_name_trgm_idx" ON "Company" USING GIN ("name" gin_trgm_ops);
