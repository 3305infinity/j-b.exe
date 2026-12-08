-- Link verification.
--
-- The application URL is the single most consequential field in a listing:
-- everything else is information, but this is the thing a person acts on.
-- Until now nothing ever checked that it still resolved, so a posting filled
-- three weeks ago linked to a dead page and looked identical to a live one.
--
-- Deliberately NOT a boolean. "We got an HTTP 200" is not the same as "this
-- link reaches the job", because a great many expired postings 302 to a
-- careers index or a homepage and answer 200 from there.
CREATE TYPE "LinkStatus" AS ENUM (
  -- Never checked. The default, and honest about it.
  'PENDING',
  -- Resolved to a page that still looks like this specific posting.
  'OK',
  -- Resolved, but landed somewhere generic — a careers index or a site
  -- root. The posting is probably gone even though the server said 200.
  'REDIRECTED',
  -- 4xx or 5xx.
  'DEAD',
  -- DNS failure, timeout, connection reset.
  'UNREACHABLE',
  -- Refused by bot protection. We cannot tell whether the job is live, and
  -- must not claim either way.
  'BLOCKED'
);

ALTER TABLE "Opportunity"
  ADD COLUMN "linkStatus"     "LinkStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "linkCheckedAt"  TIMESTAMP(3),
  ADD COLUMN "linkHttpStatus" INTEGER,
  -- Where the redirect chain actually ended. Kept so a REDIRECTED verdict
  -- can be audited rather than taken on trust.
  ADD COLUMN "linkFinalUrl"   TEXT,
  ADD COLUMN "linkNote"       TEXT;

-- The worker claims the oldest unchecked rows first.
CREATE INDEX "Opportunity_linkStatus_linkCheckedAt_idx"
  ON "Opportunity" ("linkStatus", "linkCheckedAt");
