-- Community engagement (votes, unique views, apply click-throughs) and the
-- highlight scoring that drives the featured sections.
--
-- Written by hand rather than generated, for the reason given in
-- 20261213000000_opportunity_intelligence: `prisma migrate dev` proposes
-- dropping "Opportunity"."searchVector", a generated tsvector created in
-- 20261207000000_fulltext_search and deliberately absent from schema.prisma.
-- Accepting that would delete the full-text index behind Explore.
--
-- Every statement below is additive. Nothing existing is altered or dropped:
-- confirmed applications continue to live in "Application"."appliedAt", and
-- "OpportunityView" keeps its existing per-user personalisation role.

/* -------------------------------------------------------------------------- */
/*                                   Enums                                    */
/* -------------------------------------------------------------------------- */

CREATE TYPE "VoteValue" AS ENUM ('UP', 'DOWN');

CREATE TYPE "HighlightOrigin" AS ENUM ('AUTOMATED', 'MANUAL');

/* -------------------------------------------------------------------------- */
/*                                   Votes                                    */
/* -------------------------------------------------------------------------- */

CREATE TABLE "OpportunityVote" (
  "id"            TEXT NOT NULL,
  "opportunityId" TEXT NOT NULL,
  "userId"        TEXT,
  "anonId"        TEXT,
  "value"         "VoteValue" NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL,

  CONSTRAINT "OpportunityVote_pkey" PRIMARY KEY ("id")
);

-- One active vote per voter per opportunity. Two indexes rather than one
-- because a voter is identified by exactly one of the two columns, and
-- Postgres treats NULL as distinct — so each index constrains only the rows
-- that actually carry its column.
CREATE UNIQUE INDEX "OpportunityVote_opportunityId_userId_key"
  ON "OpportunityVote"("opportunityId", "userId");
CREATE UNIQUE INDEX "OpportunityVote_opportunityId_anonId_key"
  ON "OpportunityVote"("opportunityId", "anonId");

CREATE INDEX "OpportunityVote_opportunityId_value_idx"
  ON "OpportunityVote"("opportunityId", "value");
CREATE INDEX "OpportunityVote_userId_idx" ON "OpportunityVote"("userId");
CREATE INDEX "OpportunityVote_updatedAt_idx" ON "OpportunityVote"("updatedAt");

ALTER TABLE "OpportunityVote"
  ADD CONSTRAINT "OpportunityVote_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OpportunityVote"
  ADD CONSTRAINT "OpportunityVote_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Exactly one identity, never both and never neither. Without this a client
-- that reached the handler with both set would own two unique slots.
ALTER TABLE "OpportunityVote"
  ADD CONSTRAINT "OpportunityVote_one_identity"
  CHECK (("userId" IS NULL) <> ("anonId" IS NULL));

/* -------------------------------------------------------------------------- */
/*                               View events                                  */
/* -------------------------------------------------------------------------- */

CREATE TABLE "OpportunityViewEvent" (
  "id"            TEXT NOT NULL,
  "opportunityId" TEXT NOT NULL,
  "viewerKey"     TEXT NOT NULL,
  "day"           TEXT NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OpportunityViewEvent_pkey" PRIMARY KEY ("id")
);

-- The deduplication itself. An insert that violates this is the signal that
-- the view was already counted today, which is cheaper and more reliable
-- than reading first and then writing.
CREATE UNIQUE INDEX "OpportunityViewEvent_opportunityId_viewerKey_day_key"
  ON "OpportunityViewEvent"("opportunityId", "viewerKey", "day");

CREATE INDEX "OpportunityViewEvent_opportunityId_createdAt_idx"
  ON "OpportunityViewEvent"("opportunityId", "createdAt");
CREATE INDEX "OpportunityViewEvent_createdAt_idx"
  ON "OpportunityViewEvent"("createdAt");

ALTER TABLE "OpportunityViewEvent"
  ADD CONSTRAINT "OpportunityViewEvent_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

/* -------------------------------------------------------------------------- */
/*                             Apply click-throughs                           */
/* -------------------------------------------------------------------------- */

CREATE TABLE "OpportunityApplyClick" (
  "id"            TEXT NOT NULL,
  "opportunityId" TEXT NOT NULL,
  "viewerKey"     TEXT NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OpportunityApplyClick_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OpportunityApplyClick_opportunityId_viewerKey_key"
  ON "OpportunityApplyClick"("opportunityId", "viewerKey");
CREATE INDEX "OpportunityApplyClick_opportunityId_idx"
  ON "OpportunityApplyClick"("opportunityId");
CREATE INDEX "OpportunityApplyClick_createdAt_idx"
  ON "OpportunityApplyClick"("createdAt");

ALTER TABLE "OpportunityApplyClick"
  ADD CONSTRAINT "OpportunityApplyClick_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

/* -------------------------------------------------------------------------- */
/*                           Engagement aggregates                            */
/* -------------------------------------------------------------------------- */

CREATE TABLE "OpportunityEngagement" (
  "opportunityId"         TEXT NOT NULL,
  "views"                 INTEGER NOT NULL DEFAULT 0,
  "upvotes"               INTEGER NOT NULL DEFAULT 0,
  "downvotes"             INTEGER NOT NULL DEFAULT 0,
  "applyClicks"           INTEGER NOT NULL DEFAULT 0,
  "confirmedApplications" INTEGER NOT NULL DEFAULT 0,
  "recentViews"           INTEGER NOT NULL DEFAULT 0,
  "recentVotes"           INTEGER NOT NULL DEFAULT 0,
  "trendingScore"         DOUBLE PRECISION NOT NULL DEFAULT 0,
  "computedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMP(3) NOT NULL,

  CONSTRAINT "OpportunityEngagement_pkey" PRIMARY KEY ("opportunityId")
);

CREATE INDEX "OpportunityEngagement_trendingScore_idx"
  ON "OpportunityEngagement"("trendingScore");
CREATE INDEX "OpportunityEngagement_views_idx"
  ON "OpportunityEngagement"("views");

ALTER TABLE "OpportunityEngagement"
  ADD CONSTRAINT "OpportunityEngagement_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Counters are only ever moved by atomic increments, never recomputed from a
-- value the client sent, so they cannot go negative through normal use.
-- These assert that invariant at the storage layer.
ALTER TABLE "OpportunityEngagement"
  ADD CONSTRAINT "OpportunityEngagement_nonnegative"
  CHECK ("views" >= 0 AND "upvotes" >= 0 AND "downvotes" >= 0
     AND "applyClicks" >= 0 AND "confirmedApplications" >= 0);

/* -------------------------------------------------------------------------- */
/*                            Highlight scoring                               */
/* -------------------------------------------------------------------------- */

CREATE TABLE "OpportunityHighlight" (
  "opportunityId"    TEXT NOT NULL,
  "strategy"         TEXT NOT NULL,
  "score"            DOUBLE PRECISION NOT NULL DEFAULT 0,
  "labels"           TEXT[] DEFAULT ARRAY[]::TEXT[],
  "reasons"          JSONB,
  "manualScore"      DOUBLE PRECISION,
  "manualFeatured"   BOOLEAN,
  "suppressedLabels" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "manualNote"       TEXT,
  "manualByUserId"   TEXT,
  "manualAt"         TIMESTAMP(3),
  "computedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL,

  CONSTRAINT "OpportunityHighlight_pkey" PRIMARY KEY ("opportunityId")
);

CREATE INDEX "OpportunityHighlight_strategy_score_idx"
  ON "OpportunityHighlight"("strategy", "score");
CREATE INDEX "OpportunityHighlight_manualFeatured_idx"
  ON "OpportunityHighlight"("manualFeatured");

ALTER TABLE "OpportunityHighlight"
  ADD CONSTRAINT "OpportunityHighlight_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
