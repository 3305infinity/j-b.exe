-- Personalised opportunity intelligence: delivery-tracked notifications,
-- saved searches that can actually fire, and the two pieces of per-user
-- feedback the product had nowhere to put — "not interested" and "seen".
--
-- Written by hand rather than generated. `prisma migrate dev` proposes
-- dropping "Opportunity"."searchVector", which is a generated tsvector
-- created in 20261207000000_fulltext_search and deliberately absent from
-- schema.prisma; accepting that would silently delete the full-text index
-- behind Explore. Every statement below is additive.

/* -------------------------------------------------------------------------- */
/*                                   Enums                                    */
/* -------------------------------------------------------------------------- */

CREATE TYPE "NotificationKind" AS ENUM (
  'NEW_MATCH',
  'DIGEST',
  'SAVED_SEARCH',
  'DEADLINE',
  'APPLICATION_FOLLOWUP'
);

CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'EMAIL', 'TELEGRAM');

CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

CREATE TYPE "AlertFrequency" AS ENUM ('INSTANT', 'DAILY', 'WEEKLY', 'OFF');

/* -------------------------------------------------------------------------- */
/*                             Saved searches                                 */
/* -------------------------------------------------------------------------- */

-- DAILY rather than INSTANT for existing rows: these alerts were created
-- while the feature explicitly promised no delivery, so their owners never
-- consented to instant mail. A digest is the quietest honest default.
ALTER TABLE "Alert"
  ADD COLUMN "frequency" "AlertFrequency" NOT NULL DEFAULT 'DAILY',
  ADD COLUMN "lastNotifiedAt" TIMESTAMP(3);

-- An alert created before delivery existed has no watermark, so its first
-- run would treat the entire catalogue as new. Start every existing alert
-- from now; the user can still find older listings by running the search.
UPDATE "Alert" SET "lastRunAt" = NOW() WHERE "lastRunAt" IS NULL;

CREATE INDEX "Alert_enabled_frequency_idx" ON "Alert"("enabled", "frequency");

/* -------------------------------------------------------------------------- */
/*                              Notifications                                 */
/* -------------------------------------------------------------------------- */

-- "kind" was an untyped TEXT column. The table is empty, so the type can be
-- replaced outright; USING is still spelled out so that re-running this
-- against a populated copy fails loudly instead of truncating.
ALTER TABLE "Notification"
  ALTER COLUMN "kind" TYPE "NotificationKind"
  USING ("kind"::"NotificationKind");

ALTER TABLE "Notification"
  ALTER COLUMN "body" TYPE TEXT,
  ADD COLUMN "dedupeKey" TEXT,
  ADD COLUMN "opportunityId" TEXT;

-- Backfill before the NOT NULL: the id is already unique, so an existing
-- row keeps its own identity and can never collide with a generated key.
UPDATE "Notification" SET "dedupeKey" = 'legacy:' || "id" WHERE "dedupeKey" IS NULL;

ALTER TABLE "Notification" ALTER COLUMN "dedupeKey" SET NOT NULL;

CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
CREATE INDEX "Notification_userId_kind_createdAt_idx" ON "Notification"("userId", "kind", "createdAt");

ALTER TABLE "Notification"
  ADD CONSTRAINT "Notification_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "NotificationDelivery" (
  "id" TEXT NOT NULL,
  "notificationId" TEXT NOT NULL,
  "channel" "NotificationChannel" NOT NULL,
  "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- The unique pair is load-bearing, not hygiene: a worker claims a channel
-- by inserting this row, so a duplicate insert is how a second worker
-- discovers the message is already being sent.
CREATE UNIQUE INDEX "NotificationDelivery_notificationId_channel_key"
  ON "NotificationDelivery"("notificationId", "channel");
CREATE INDEX "NotificationDelivery_status_createdAt_idx"
  ON "NotificationDelivery"("status", "createdAt");

ALTER TABLE "NotificationDelivery"
  ADD CONSTRAINT "NotificationDelivery_notificationId_fkey"
  FOREIGN KEY ("notificationId") REFERENCES "Notification"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

/* -------------------------------------------------------------------------- */
/*                            Per-user feedback                               */
/* -------------------------------------------------------------------------- */

CREATE TABLE "DismissedOpportunity" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "opportunityId" TEXT NOT NULL,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "DismissedOpportunity_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DismissedOpportunity_userId_opportunityId_key"
  ON "DismissedOpportunity"("userId", "opportunityId");
CREATE INDEX "DismissedOpportunity_userId_idx" ON "DismissedOpportunity"("userId");

ALTER TABLE "DismissedOpportunity"
  ADD CONSTRAINT "DismissedOpportunity_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DismissedOpportunity"
  ADD CONSTRAINT "DismissedOpportunity_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "OpportunityView" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "opportunityId" TEXT NOT NULL,
  "views" INTEGER NOT NULL DEFAULT 1,
  "viewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OpportunityView_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OpportunityView_userId_opportunityId_key"
  ON "OpportunityView"("userId", "opportunityId");
CREATE INDEX "OpportunityView_userId_viewedAt_idx"
  ON "OpportunityView"("userId", "viewedAt");

ALTER TABLE "OpportunityView"
  ADD CONSTRAINT "OpportunityView_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OpportunityView"
  ADD CONSTRAINT "OpportunityView_opportunityId_fkey"
  FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
