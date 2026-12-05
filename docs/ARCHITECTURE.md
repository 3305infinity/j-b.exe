# Architecture

## The unified pipeline

```
ATS discovery          src/server/ingestion/discovery/
      ↓                detect ATS from a careers URL, probe the board
job ingestion          src/server/ingestion/   (6 connectors, unchanged)
      ↓                fetch → normalise → validate → dedupe → upsert
persistent store       PostgreSQL: Opportunity + OpportunitySource
      ↓
unified catalog        src/server/catalog/     ← the single read path
      ↓                reads the SAME rows ingestion writes
extraction queue       BullMQ over Redis       (queue "intelligence")
      ↓
intelligence           src/server/intelligence/
      ↓                rules extraction, optional LLM gap-fill
persisted evidence     JobIntelligence + ExtractedField + JobSkill
      ↓                            + ExtractionHistory (append-only)
product APIs           /api/opportunities, /api/opportunities/[id]
```

`src/server/pipeline/orchestrator.ts` is the seam. It contains no ingestion
logic and no extraction logic — it calls `runSync` and `processBatch` exactly
as they already existed, and does the one thing neither could do alone: hand
the first's output to the second.

## How the two-store problem was resolved

**There was never a second copy of a job.** In Postgres, ingestion and
intelligence already shared one `Opportunity` table joined by foreign key.
What was missing was a *read path*: the product read from a separate
in-memory array in `src/lib/repository.ts` that nothing populated, so ingested
jobs never surfaced and `extract:live` was needed to see anything.

The fix is `CatalogRepository` — a read-only interface over the same rows:

| Concern | Owner | Writes | Reads |
|---|---|---|---|
| Job facts | `IngestionStore` | `Opportunity`, `OpportunitySource` | — |
| Extracted meaning | `IntelligenceStore` | `JobIntelligence`, `ExtractedField`, `JobSkill` | — |
| Product read | `CatalogRepository` | *nothing* | both, joined |

One job has one identity (`Opportunity.id`) across all three layers. There is
no synchronisation job, because there is nothing to synchronise.

`createStore()`, `createIntelligenceStore()` and `createCatalog()` all switch
on the same `INGESTION_STORE` env var, so the three layers can never disagree
about where the data lives.

## Idempotency and change detection

Two independent gates, so unchanged work is never repeated:

1. **Ingestion** compares `Opportunity.contentHash` (title, location, salary,
   deadline, apply URL, description). An unchanged job is `unchanged`; a
   changed one is `updated` and its columns are rewritten.
2. **Extraction** compares `JobIntelligence.descriptionHash`. Only a changed
   description or a bumped `EXTRACTION_VERSION` triggers re-extraction.

So a listing whose *location* changed updates in the catalog without paying
for re-extraction, and a re-run over an unchanged board does no writes at all.

Only the **primary source** may rewrite canonical content. A second source
reporting the same job contributes a reference and its raw payload, but
cannot overwrite a description the primary source published — otherwise the
row would flip-flop with sync order.

## Safety properties

These are enforced in code and covered by the integration suite:

- **A failed board sync cannot close the catalog.** `closeMissing` runs only
  if at least one board succeeded; otherwise a network outage would look like
  every job vanishing.
- **A failed extraction cannot remove a job.** Extraction is additive. A job
  with no intelligence reports `NOT_EXTRACTED` — a normal state, not an error
  — and its application link still works.
- **An unavailable LLM cannot block the pipeline.** Rules extraction is the
  primary path; the model only fills gaps, behind a timeout.
- **A closed job is marked, never deleted.** Lifecycle is
  `NEW → ACTIVE → CLOSED/EXPIRED → REOPENED`, and a job only closes once
  *every* source has dropped it.
- **Nothing is fabricated.** A field the employer did not state stays null.

## Running it

```bash
docker run -d --name noddy-pg -e POSTGRES_PASSWORD=noddy \
  -e POSTGRES_USER=noddy -e POSTGRES_DB=noddy -p 5432:5432 postgres:16-alpine
docker run -d --name noddy-redis -p 6379:6379 redis:7-alpine

npx prisma migrate deploy
npm run worker            # ingestion + extraction + expiry workers
npm run dev
```

With `INGESTION_STORE=prisma` and `DATABASE_URL` set, ingestion persists and
the product APIs read it. Without them, all three layers fall back to
in-memory stores with identical semantics, so the app runs with no database.

## Verification

| Command | What it covers | Infrastructure |
|---|---|---|
| `npm run verify` | filters, sorting, repository | none |
| `npm run verify:ingestion` | connectors, dedup, lifecycle, retries | stubbed fetch |
| `npm run verify:intelligence` | extraction, eligibility, LLM failure modes | stubbed LLM |
| `npm run verify:integration` | persistence, queueing, transactions | **real PG + Redis** |
| `npm run verify:e2e` | the full 9-stage journey | **real PG + Redis + live ATS** |

`verify:integration` and `verify:e2e` refuse to run without `DATABASE_URL`
and `REDIS_URL`. They have no in-memory fallback by design — the guarantees
they check are only meaningful against real infrastructure.

Both require `NODE_OPTIONS=--conditions=react-server`, because the Prisma
stores are marked `server-only` and that package resolves to a throwing stub
outside Next's module conditions.
