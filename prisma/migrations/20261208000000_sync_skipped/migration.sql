-- A sync that had nothing to sync did not succeed.
--
-- A source with no boards registered previously finished as SUCCESS, which
-- stamped lastSuccessfulSyncAt and marked the source HEALTHY. Five sources
-- sat in exactly that state — reporting "SUCCESS, 0 created" on every run
-- while being completely unconfigured — and nothing in the admin view gave
-- any hint that they had never fetched a single listing.
ALTER TYPE "SyncStatus" ADD VALUE IF NOT EXISTS 'SKIPPED';
