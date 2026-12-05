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
jobs never surfaced and `extract:live` was needed to see anything. That file
has since been deleted — nothing in the product can read a catalog that is
not the database.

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
docker run -d --name jbfinder-pg -e POSTGRES_PASSWORD=jbfinder \
  -e POSTGRES_USER=jbfinder -e POSTGRES_DB=jbfinder -p 5432:5432 postgres:16-alpine
docker run -d --name jbfinder-redis -p 6379:6379 redis:7-alpine

npx prisma migrate deploy
npm run worker            # ingestion + extraction + expiry workers
npm run dev
```

With `INGESTION_STORE=prisma` and `DATABASE_URL` set, ingestion persists and
the product APIs read it. Without them, all three layers fall back to
in-memory stores with identical semantics, so the app runs with no database.

## The frontend's data path

Every page reads the API. No component imports a catalog, and no component
holds one — the browser never downloads listings in order to filter them.

```
component  ->  SWR hook  ->  /api/...  ->  CatalogRepository  ->  Postgres
               (cache,        (filters      (one job identity)
                dedup,         in SQL)
                optimistic)
```

| Layer | File | Responsibility |
|---|---|---|
| Filter state | `src/lib/explore-filters.ts` | URL <-> `Filters`, pure and testable |
| URL binding | `src/hooks/use-filters.ts` | the same thing, bound to the address bar |
| Transport | `src/lib/api.ts` | `fetcher`, types, and the display formatters |
| Projections | `src/server/catalog/{card,detail}.ts` | what a list item needs vs. what a detail page needs |
| Clause | `src/server/catalog/where.ts` | "unknown is never a match", in one place |
| Session | `src/server/session.ts` | the anonymous cookie, and what it is not |

### Three rules the UI enforces

**Unknown is never a match.** A stipend floor requires `compensationKind =
PAID` *and* a non-null figure; a deadline window requires a stated deadline.
A listing the employer said nothing about is excluded rather than assumed in.
Tested directly in `verify-filters.ts`, where the clause is asserted on
without a database.

**Explicit and inferred never mix.** `requiredSkills` and `preferredSkills`
are the employer's words and are the only skills a card shows. Inferred
skills appear solely on the detail page, inside a block that says we guessed
them and that not having them does not make you ineligible.

**Apply is not Track.** Pressing Apply opens the employer's own URL in a new
tab and writes nothing. Only an explicit Track creates an `Application`, and
only reaching the Applied stage stamps `appliedAt`. The board is the user's
record of what they did, so it must contain only what they said they did.

## Discovery

```
query ──▶ searchIds()          raw SQL, tsvector + trigram, ranked ids
            │
            ▼
         buildWhere(filters, ids)   every other filter, one tested clause
            │
            ▼
         searchExplore()       page, re-sorted by rank when relevant
```

Search is resolved to ids before the main query rather than inside it,
because Prisma cannot express `tsvector @@ tsquery`. Doing it this way keeps
stipend, batch, deadline and skill filters in the single clause that
`verify-filters` already asserts against, instead of forking the search path
into hand-written SQL that would drift from it.

`recommend()` is deliberately pure — it takes jobs and a profile and returns
an ordering. It does not query, which is what makes it cheap to exercise
directly in `verify-intelligence` alongside the eligibility engine it wraps.

The separation it exists to protect:

| | Question | Failure handling |
|---|---|---|
| Eligibility | Does a stated rule exclude this person? | Removed, blocker named |
| Relevance | Is this the kind of job they want? | Ranked lower |

Unknown eligibility is neither. The job stays, and its verdict stays
unresolved.

## Authentication

Better Auth owns password hashing (scrypt), session tokens, verification
tokens and cookie handling. `src/server/auth/` configures it; nothing in this
repo implements password or session cryptography.

```
browser                         server
───────                         ──────
authClient (no secrets)  ──▶    /api/auth/*        Better Auth
useAuth()                ──▶    get-session         (cookie cache, 5 min)
                                     │
component ──▶ /api/saved ──▶ requireUser() ──▶ Postgres session row
```

### The two checks, and why both exist

`src/middleware.ts` is **optimistic**: it only looks for a cookie, because
middleware runs on the edge with no database. A forged cookie gets past it.
It exists so a signed-out visitor lands on the login page instead of watching
a dashboard render and fill with empty states.

`requireUser()` in `src/server/session.ts` is **authoritative**: it validates
the session against Postgres on every protected request. This is the security
boundary. The suite proves the distinction by presenting an invented token
and getting a 401.

### Authorisation

Route handlers derive the user id from the session, never from a request body
or a path parameter. Every user-owned query carries `userId` alongside the row
id, so `PATCH /api/applications/<someone else's id>` matches nothing and
returns 404 — which is also the right answer to an id-guesser, since it does
not confirm the row exists. `verify-auth` asserts this directly with two
accounts.

### What is deliberately not enforced

Email verification does not gate sign-in. There is no mail provider in this
build, so links are printed to the server log; gating on an email nobody can
receive would lock out every user. The UI shows an unverified banner and says
plainly where the link went.

### Rate limiting

Counted in Postgres (`RateLimit`), so it works without Redis and survives a
restart. Sign-in, sign-up, password reset and verification mail each have
their own ceiling. The ceilings are tunable per deployment — a test host has
to raise the sign-up allowance, because an end-to-end suite legitimately
creates several accounts a minute — but there is no switch that turns
throttling off, only a different number.

## LLM provider

Only two providers exist: `groq` (free tier) and `rules-only`. No paid
provider is implemented anywhere in the codebase, which is a stronger
guarantee than a config flag — a typo cannot enable billing for something
that does not exist. Naming one (`LLM_PROVIDER=anthropic`) is a hard
configuration error, not a fallback.

```
LLM_PROVIDER=groq
GROQ_API_KEY=gsk_...
GROQ_MODEL=openai/gpt-oss-20b     # free tier
LLM_ENABLED=true
```

Groq is called over its OpenAI-compatible `/chat/completions` endpoint with
plain `fetch` — one POST and one JSON parse, so no SDK is needed. Requests
use `temperature: 0` and `response_format: {type: "json_object"}`.

### Free-tier protection

Running out of quota is a *handled state*, not an error. When the budget is
spent the pipeline stops calling the model and carries on with rules
extraction; no job is dropped and nothing escalates to a paid plan.

| Control | Default | Env |
|---|---|---|
| Tokens per job | 1,200 | `LLM_MAX_TOKENS_PER_JOB` |
| Requests per UTC day | 500 | `LLM_DAILY_REQUEST_BUDGET` |
| Tokens per UTC day | 400,000 | `LLM_DAILY_TOKEN_BUDGET` |
| Min gap between calls | 2,000 ms | `LLM_MIN_REQUEST_INTERVAL_MS` |
| Timeout | 20,000 ms | `LLM_TIMEOUT_MS` |
| Attempts | 2 | `LLM_MAX_ATTEMPTS` |

Spend is tracked per UTC day in `LlmUsageDay` with atomic increments, so two
workers cannot both read "499 of 500 used" and each decide they have room,
and a restart cannot reset the day's quota. Every call is logged to
`LlmRequestLog` with tokens, latency and outcome.

A `429` honours Groq's own `retry-after` / `x-ratelimit-reset-*` headers
rather than guessing a backoff. A `401` is never retried — a bad key will not
become valid, and retrying burns quota for nothing.

### What the model is allowed to do

It fills gaps rules extraction left, and nothing else:

- It **never overwrites** a value the rules extractor already proved.
- Every value must carry a quote that appears **verbatim** in the
  description; ungrounded values are discarded and recorded as a warning.
- Values are range-checked (CGPA 0–10, batches 2018–2034) even when quoted.
- A truncated completion is treated as malformed, not as an opinion.
- Inferred skills can never become requirements.

Provider status, the day's spend and the reason the model is idle are exposed
at `GET /api/admin/extraction`.

## Verification

| Command | What it covers | Infrastructure |
|---|---|---|
| `npm run verify` | URL filters and the SQL clause they build | none |
| `npm run verify:ingestion` | connectors, dedup, lifecycle, retries | stubbed fetch |
| `npm run verify:intelligence` | extraction, eligibility, LLM failure modes | stubbed LLM |
| `npm run verify:integration` | persistence, queueing, transactions | **real PG + Redis** |
| `npm run verify:e2e` | the full 9-stage journey | **real PG + Redis + live ATS** |
| `npm run verify:auth` | auth, isolation, CSRF, rate limits | **a running app + real PG** |
| `npm run verify:frontend` | the 10-step user journey over HTTP | **a running app + real PG** |
| `npm run verify:groq` | the Groq provider | **live Groq API** (SKIPPED without a key) |

`verify:integration` and `verify:e2e` refuse to run without `DATABASE_URL`
and `REDIS_URL`. They have no in-memory fallback by design — the guarantees
they check are only meaningful against real infrastructure.

Scripts that import the Prisma stores pass `--conditions=react-server` in
their npm script, because those modules are marked `server-only` and that
package resolves to a throwing stub outside Next's module conditions.
`verify` and `verify:frontend` do not need it: the first imports only pure
modules, and the second talks to the app over HTTP like a browser does.
