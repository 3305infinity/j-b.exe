-- Truthful sync outcomes.
--
-- SKIPPED was added last migration to stop an unconfigured source reporting
-- SUCCESS. It only ever meant one thing — "no boards registered" — so it is
-- renamed to say that outright rather than leaving callers to infer it.
ALTER TYPE "SyncStatus" RENAME VALUE 'SKIPPED' TO 'UNCONFIGURED';

-- A board that fetched cleanly and returned nothing is a different fact from
-- one that returned listings, and from one that failed. Collapsing it into
-- SUCCESS hides a board that has gone quiet — a renamed company slug, or a
-- careers page emptied out — behind a green tick.
ALTER TYPE "SyncStatus" ADD VALUE IF NOT EXISTS 'EMPTY';
