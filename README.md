# Noddy — opportunity discovery platform

A job and opportunity discovery product for students and early-career folk:
internships, full-time and part-time jobs, hackathons, buildathons, coding
competitions, scholarships, fellowships, research roles and developer programs
in one searchable place.

> **No fabricated data.** Every listing comes from a real source API. The
> catalog is empty until an ingestion run populates it — see below.

**Architecture:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the
unified pipeline, how the ingestion and intelligence layers share one job
identity, and the safety properties the integration suite enforces.

## Stack

| | |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack, React 19) |
| Language | TypeScript (strict) |
| Styling | Tailwind CSS v4, CSS-first `@theme` tokens |
| Components | shadcn-compatible layout, Radix primitives |
| Animation | Framer Motion |
| Icons | lucide-react |
| Database | Prisma 7 + PostgreSQL — schema + migration ready |
| Jobs | BullMQ + Redis — scheduler and workers implemented |

## Getting started

```bash
npm install
npm run dev      # http://localhost:3000
npm run build    # production build (strict)
npm run lint     # eslint, including React Compiler rules
npm run verify              # filters, sorting, repository
npm run verify:ingestion    # 101 checks: connectors, dedupe, lifecycle
npm run verify:intelligence # 167 checks: extraction, eligibility, LLM failure
npm run verify:all          # the three above, no infrastructure needed

# Real infrastructure. Needs DATABASE_URL + REDIS_URL; no in-memory fallback.
npm run verify:integration  # 65 checks against real PostgreSQL + Redis
npm run verify:e2e          # the 9-stage journey, incl. a live ATS
npm run verify:groq         # the Groq provider; SKIPPED without GROQ_API_KEY
npm run verify:real         # integration + e2e
```

No environment variables are needed to run it.

## The ingestion engine

Listings are collected automatically from public ATS APIs. No job is ever
typed in by hand, and none is fabricated.

### Running it

```bash
npm run ingest -- --list                      # registry + health
npm run ingest -- --source greenhouse --board vercel --limit 25
npm run ingest -- --all                       # every demo board
npm run ingest -- --discover <careers-url>    # detect a company ATS
npm run ingest -- --expire                    # expire past-deadline listings
npm run worker                                # scheduled runs (needs REDIS_URL)
```

Writes to an in-memory store by default, so this is safe to run against live
APIs with no database. Set `INGESTION_STORE=prisma` and `DATABASE_URL` to
persist.

### Working connectors

All six are implemented against documented public APIs and verified against
live boards — no scraping, no credentials, no bot evasion.

| Source | Endpoint | Notes |
|---|---|---|
| Greenhouse | `boards-api.greenhouse.io` | HTML content is double-escaped |
| Lever | `api.lever.co/v0/postings` | Structured salary + workplace type |
| Ashby | `api.ashbyhq.com/posting-api` | Compensation only if employer opts in |
| Workable | `apply.workable.com/api/v1` | One row per location, shared shortcode |
| Recruitee | `{sub}.recruitee.com/api/offers` | Returns drafts; filtered to published |
| SmartRecruiters | `api.smartrecruiters.com/v1` | Paginated; descriptions need a 2nd call |

### Sources that are *not* implemented

Each is registered with its access requirement, and fails loudly rather than
silently returning nothing:

- **LinkedIn, Indeed, Glassdoor** — partner/licensed API only. Scraping is
  prohibited by their terms. Not implemented, and not implementable by
  scraping.
- **Unstop, HiringCafe, HackerEarth, HackerRank, AccioJob, Instahyre,
  Naukri** — no public listings API; each needs a partnership or licence.
- **SerpApi, Reddit** — implemented but need `SERPAPI_KEY` /
  `REDDIT_CLIENT_ID`+`REDDIT_CLIENT_SECRET`. Both are **discovery only**:
  they find company career pages and detect the ATS. They never turn a search
  snippet or a Reddit post into a listing.

### How a run works

```
boards -> fetch -> normalise -> validate -> dedupe -> upsert -> lifecycle
```

**Deduplication** matches in confidence order and stops at the first hit:
same source + external id, then same application URL, then company + title +
location, then a fuzzy title match within the same location. One canonical
`Opportunity` holds many `OpportunitySource` rows, each keeping its raw
payload verbatim so normalisation can be re-run without re-fetching.

The same role in a different city is deliberately **not** a duplicate.

**Lifecycle** is NEW -> ACTIVE -> CLOSED/EXPIRED -> REOPENED. A listing only
closes once *every* source has dropped it.

**Reliability**: per-source rate limiting, exponential backoff with jitter,
retries on 5xx/429/timeouts but never on 404, auto-disable for boards that
404, and per-source health derived from consecutive failures.

### The rules this engine follows

- **Never fabricate a job.** Every listing traces to a source payload.
- **Never invent salary, deadline, batch eligibility, degree or branch.**
  A figure without a stated period is discarded rather than assumed monthly.
  No public ATS states graduation batch, so those fields stay empty.
- **A listing that cannot be classified is rejected, not bucketed.** ATS
  sources carry a contextual default (an ATS is an employment board); mixed
  sources carry none.
- **Application URLs are preserved exactly** as the source gave them.
- **A total outage never closes the catalog.** `closeMissing` only runs when
  at least one board succeeded — otherwise a network blip would look like
  every job vanishing. This is tested.

### Admin dashboard

`/admin` shows source coverage, per-board job counts, health, stale sources,
sync history with created/updated/closed/rejected/merged counts, discovered
companies, and the exact access requirement for every unimplemented source.

## The intelligence layer

Raw listings are turned into structured, searchable opportunities. The
governing rule: **a value without evidence is not a value.**

### Running it

```bash
npm run extract                               # sample description, full output
npm run extract -- --file <path>              # extract from a description file
npm run extract -- --eligibility --grad-year 2027 --cgpa 8
npm run extract:live -- --source greenhouse --board vercel --limit 10
```

`extract:live` runs the extractor against real descriptions pulled from a
public ATS and prints per-field coverage. That is the honest measure; the
offline suite uses curated text.

### Evidence on every field

Each extracted value carries the snippet it came from, how it was obtained,
a confidence score, and whether the employer **stated** it or we **inferred**
it:

```json
{
  "value": [2027],
  "snippet": "- Graduating in the 2027 batch",
  "confidence": 0.85,
  "method": "pattern",
  "assertion": "explicit",
  "note": "Graduation years stated alongside a batch keyword"
}
```

Four categories are kept strictly separate and never merged:

| Category | Meaning |
|---|---|
| Required skills | Named in a requirements section or a "must have" sentence |
| Preferred skills | Named in a preferred / nice-to-have section |
| **Inferred skills** | Associated with the role. **Advisory only, never a requirement.** |
| Unknown fields | Looked for, not found. Listed explicitly. |

Inferred skills carry no snippet — because nothing in the description says
them — and the eligibility engine ignores them entirely.

### Compensation

**Undisclosed and unpaid are different states and never collapse.** An
employer who said nothing is `undisclosed`; one who wrote "unpaid internship"
is `unpaid`. `performance-based` is its own category again.

The employer's wording is preserved in `rawText` and is authoritative. The
normalised monthly-INR figure is an estimate built on a static FX table
(`compensation/currency.ts`) and is always returned with its rate date, so a
stale rate is visible rather than silent. A figure with no stated period is
discarded rather than assumed monthly.

### Eligibility

Four verdicts, with a reason for every individual check:

- `ELIGIBLE` — meets every stated requirement
- `PROBABLY_ELIGIBLE` — nothing blocking, or only soft criteria unmet
- `INELIGIBLE` — fails a hard requirement
- `INSUFFICIENT_INFO` — a stated requirement could not be checked

**A requirement we cannot check is never a pass.** If a job says "2027 batch
only" and the candidate's graduation year is unset, the verdict is
`INSUFFICIENT_INFO` with `missingProfileFields: ["gradYear"]` — not
`ELIGIBLE`. A hard blocker outranks unknowns.

### The LLM is optional

The provider is **Groq's free tier** (`openai/gpt-oss-20b`). No paid provider
is implemented in the codebase at all, and naming one in `LLM_PROVIDER` is a
configuration error rather than a fallback. Daily request and token budgets
are enforced in Postgres; when the free quota is spent the pipeline simply
stops calling the model and carries on.

Rules-based extraction is the primary path: deterministic, offline, always
available. The LLM only fills gaps, under three rules enforced in code:

1. It never overwrites a value the rules extractor already proved.
2. Every value needs a verbatim quote that **actually appears** in the
   description. Ungrounded values are discarded and recorded as a warning.
3. Timeouts, retries, malformed JSON and provider outages all return the
   rules result unchanged. Extraction never fails because a model was down.

### Reprocessing

`EXTRACTION_VERSION` is bumped when extraction logic changes. Rows below it
are reprocessed; rows at it with an unchanged description hash are skipped.
Re-running on unchanged input is a no-op, so reprocessing is safe on a timer.

```bash
curl -X POST localhost:3000/api/admin/extraction/reprocess   -d '{"staleOnly": true}'
```

### API

| Endpoint | Purpose |
|---|---|
| `GET /api/skills` | Taxonomy with aliases (`?q=`, `?category=`) |
| `GET /api/intelligence` | Paginated search (`?skills=`, `?minMonthlyInr=`) |
| `GET /api/jobs/[id]/intelligence` | Full record (`?evidence=false` for values only) |
| `GET /api/jobs/[id]/compensation` | Stated vs normalised, with disclaimer |
| `POST /api/jobs/[id]/eligibility` | Verdict + per-check reasons |
| `GET /api/admin/extraction` | Coverage, versions, review queue |
| `POST /api/admin/extraction/reprocess` | Re-extract |

## Database and queue

`prisma/schema.prisma` (12 tables) covers both the product and the engine.
The initial migration is generated at
`prisma/migrations/20261204000000_init/migration.sql`.

```bash
npm run db:generate
npm run db:migrate     # needs DATABASE_URL
```

The engine writes through an `IngestionStore` port with two implementations —
in-memory and Prisma — sharing identical semantics, so the test suite covers
both. BullMQ schedules one repeating job per source plus a daily expiry sweep;
without `REDIS_URL` everything still runs inline.

## Routes

| Route | What it is |
|---|---|
| `/` | Marketing landing page |
| `/explore` | Opportunity search — all filters, URL-synced |
| `/opportunities/[id]` | Listing detail (dynamic; real 404 when missing) |
| `/saved` | Your shortlist |
| `/applications` | Kanban tracker across six stages |
| `/dashboard` | Deadlines, pipeline, shortlist |
| `/insights` | Funnel, response rate, category breakdown |
| `/profile` | Details, skills and preferences |
| `/settings` | Appearance, notifications, local data |

## Project structure

```
src/
├── app/
│   ├── page.tsx              landing page (own chrome)
│   ├── (app)/                everything behind the sidebar shell
│   └── globals.css           design tokens, keyframes, utilities
├── components/
│   ├── ui/                   primitives (shadcn target folder)
│   ├── app/                  shell: sidebar, topbar, global search
│   ├── landing/              landing page sections
│   ├── explore/              search, filters, cards, detail view
│   ├── applications/         the Kanban board
│   ├── dashboard/ insights/ profile/ saved/ settings/
│   └── providers/            toast + landing search context
├── hooks/                    localStorage stores and URL filter state
├── lib/
│   ├── types.ts              the domain model
│   ├── taxonomy.ts           types, stages, filter vocabularies
│   ├── filters.ts            parse / serialise / match / sort
│   ├── repository.ts         the ONLY data access point
│   └── sources/              adapter contract + normaliser (registry empty)
├── server/queue.ts           BullMQ scaffolding (server-only)
└── prisma/schema.prisma      the production database target
```

## What works today

Every control does what it says, against whatever the catalog contains:

- **Search and filters combine.** Sixteen dimensions stack: keyword, company,
  location, type, role category, skills, mode, batch, degree, branch, stipend
  range, experience, deadline window, source, freshness, no-experience-only.
- **Filter state lives in the URL**, so any view is linkable and survives
  reload. The landing page deep-links into it.
- **Saving and tracking persist** to localStorage and start empty — no seeded
  sample board, no sample profile.
- **The Kanban board** drags between six stages, with arrow buttons and a
  per-card menu as accessible alternatives.
- **Insights are computed entirely from your own board.** There are no
  illustrative figures on that page.
- **Global search** (`Cmd/Ctrl+K`) with keyboard navigation.
- **Theme toggle** persists with no flash on reload.
- **Apply** opens the original posting when the source provides a URL, and
  marks the listing as applied on your board.

## Notable decisions

**Cache Components is disabled.** It requires every dynamic read to sit behind
Suspense, which forced `/opportunities/[id]` to stream a 200 shell before
`notFound()` could run — turning every expired listing into a soft 404. For a
job board, where listings disappear constantly, correct 404s matter more than
partial prerendering. See the comment in `next.config.ts`.

**Relative day offsets, not timestamps, at the view layer.** Listings carry ISO
timestamps for provenance; the repository converts them to `deadlineInDays` /
`postedDaysAgo` at the boundary. Components never read the clock during render,
so server and client markup always agree.

**Chart colours are validated, not chosen by eye.** The categorical pair passes
lightness-band, chroma-floor, colour-vision-deficiency separation and contrast
checks against each mode's surface. Dark mode has its own validated steps.

## Known gaps

- The React UI (`/explore`, `/saved`, the opportunity detail page) still reads
  the in-memory client catalog, not the persistent one. The **product APIs**
  are wired to PostgreSQL and verified end to end; connecting the UI pages to
  them is the remaining step.
- **The Groq integration has never completed an authenticated call.** No API
  key was available, so `verify:groq` reports SKIPPED. The live endpoint and
  its 401 path *are* verified; the success path is covered only by stubs.
- Only Greenhouse was used for end-to-end verification. The other five
  connectors are covered by the offline suite and by live fetches, but not by
  the full persist → queue → extract → API journey.
- No authentication; profile and board are browser-local.
- Prisma and BullMQ are wired but not connected.
- Light mode is functional but the product was designed dark-first.
- Career Buddy (the AI assistant surface) is not built.
