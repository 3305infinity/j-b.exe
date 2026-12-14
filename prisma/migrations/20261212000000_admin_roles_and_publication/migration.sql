-- Admin roles, and an editorial publication state for opportunities.
--
-- Both columns are additive and default to the behaviour that was already
-- in place, so existing rows keep working untouched:
--
--   * every existing account becomes USER, which is what they effectively
--     were — there was no role system at all before this.
--   * every existing opportunity becomes PUBLISHED, because each one came
--     from a source that had already published it. Backfilling DRAFT would
--     have emptied the public catalogue.

CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');
CREATE TYPE "PublicationState" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

ALTER TABLE "User"
  ADD COLUMN "role" "UserRole" NOT NULL DEFAULT 'USER';

ALTER TABLE "Opportunity"
  ADD COLUMN "publication" "PublicationState" NOT NULL DEFAULT 'PUBLISHED',
  ADD COLUMN "publishedAt" TIMESTAMP(3),
  ADD COLUMN "adminManaged" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "createdByUserId" TEXT,
  ADD COLUMN "updatedByUserId" TEXT;

-- Backfill publishedAt for rows that are already public, so "recently
-- added" has something to order admin listings against later. createdAt is
-- used rather than postedAt: this records when *we* made it visible, which
-- for an ingested row is when it landed.
UPDATE "Opportunity" SET "publishedAt" = "createdAt" WHERE "publishedAt" IS NULL;

CREATE INDEX "Opportunity_publication_lifecycle_idx"
  ON "Opportunity"("publication", "lifecycle");
CREATE INDEX "Opportunity_adminManaged_idx"
  ON "Opportunity"("adminManaged");
