# J\*B Finder — opportunity discovery platform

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
npm run verify              # 64 checks: URL filters and the SQL clause they build
npm run verify:ingestion    # 104 checks: connectors, dedupe, lifecycle
npm run verify:intelligence # 220 checks: extraction, eligibility, LLM failure
npm run verify:all          # the three above, no infrastructure needed

# Real infrastructure. Needs DATABASE_URL + REDIS_URL; no in-memory fallback.
npm run verify:integration  # 65 checks against real PostgreSQL + Redis
npm run verify:e2e          # the 9-stage journey, incl. a live ATS
npm run verify:auth         # auth, isolation, CSRF, rate limits
npm run verify:journey      # the critical user journey, start to finish
npm run verify:groq         # the Groq provider; SKIPPED without GROQ_API_KEY
npm run verify:real         # integration + e2e + auth + journey
```

`verify:auth` and `verify:journey` drive the running app over HTTP, so
build and start it first. Both legitimately create accounts, which the
production rate limits would throttle, so raise the ceilings on a test host —
throttling cannot be switched off, only loosened:

```bash
npm run build
npm run ingest              # the catalog must have listings

AUTH_SIGNUP_MAX=100 AUTH_SIGNIN_MAX=20 AUTH_RESET_MAX=50   BETTER_AUTH_URL=http://localhost:3000   npm start > ./tmp/server.log 2>&1 &

APP_URL=http://localhost:3000 AUTH_SIGNIN_MAX=20   AUTH_LOG_FILE=./tmp/server.log npm run verify:auth
APP_URL=http://localhost:3000 npm run verify:journey
```

`verify:journey` walks one person through the whole product — sign up,
onboard, explore real listings, filter, open a job, check eligibility, save
it, follow the employer's link, track the application, sign back in and find
everything still there. It is one walkthrough rather than a battery of
assertions: the exhaustive security checks live in `verify:auth`, and
repeating them would be noise.

`AUTH_LOG_FILE` is what lets the auth suite drive email verification and password
reset end to end: this build has no mail provider, so those links are printed
to the server log, and the suite reads them back and follows them. Without it
those three checks report as skipped rather than quietly passing.

The UI runs without environment variables, but with no `DATABASE_URL` the
catalog is empty and every page says so rather than showing sample listings.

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
| `/login` `/signup` | Account access |
| `/forgot-password` `/reset-password` | Password recovery |
| `/onboarding` | Three skippable steps after sign-up |
| `/settings` | Appearance, notifications, your account and data |

Each page reads the API; none of them bundle a catalog. Filter state lives in
the query string, so `/explore?type=INTERNSHIP&batch=2027&paid=1` is a
shareable search that the server re-runs in SQL.

## Accounts

Sign-up, sign-in, sign-out, email verification and password reset are handled
by [Better Auth](https://better-auth.com) against the same Postgres database.
Nothing about password hashing, token generation or cookie signing is written
by hand here — that is the single most expensive thing to get subtly wrong,
and nothing about this product justifies writing it.

What this repo is responsible for, in `src/server/auth/`:

- the secret, which is **fatal to omit in production** rather than silently
  defaulted
- cookie flags: `HttpOnly`, `SameSite=Lax`, `Secure` outside development
- rate limits, counted in Postgres so they work without Redis and survive a
  restart — tunable per deployment, never switchable off
- outbound email, which currently has **no provider**: verification and reset
  links are printed to the server log, and every surface that mentions them
  says so instead of telling a user to check an inbox

`src/server/session.ts` exposes `requireUser()`, the one way a route handler
gets a user id. Handlers never read an id from a request body or a path
parameter, and every user-owned query is additionally scoped by `userId`, so
addressing another account's row returns 404 rather than their data.

Browsing is deliberately public. An account is needed only to save a job,
track an application, see personalised eligibility, edit a profile or keep a
saved search.

### Onboarding

A three-step flow after sign-up, every step skippable, nothing gated on it.
It collects graduation year, degree, branch, college, CGPA, backlogs, skills,
preferred roles, locations, modes, types and expected stipend — all editable
later from `/profile`.

What an empty profile costs is a real eligibility answer, not access. Left
blank, a field makes the engine report INSUFFICIENT_INFO and name the field;
it never guesses and never silently passes.

### Personalised eligibility

`GET /api/jobs/[id]/eligibility` reads the signed-in user's stored profile —
not a profile sent by the client — and returns one of four verdicts:

| Verdict | Means |
|---|---|
| `ELIGIBLE` | every stated requirement is met |
| `PROBABLY_ELIGIBLE` | met what was stated, some criteria were never stated |
| `INELIGIBLE` | a stated requirement is failed; the blocker is named |
| `INSUFFICIENT_INFO` | a stated requirement cannot be checked; the field is named |

`blockers` and `unknowns` are separate arrays and are rendered separately. A
requirement we cannot check is not a requirement you failed, and collapsing
the two is the obvious bug this design exists to prevent.

There is no match percentage. Skill overlap is returned, labelled advisory,
and does not move the verdict — the employer decides what is required.

## Discovery

### Search

PostgreSQL full-text search, no external service. A generated `tsvector`
column on `Opportunity` covers title (weight A), skills (B), location (C)
and the description (D); company name lives on another table, so it is
matched separately and given its own rank boost.

Queries go through `websearch_to_tsquery`, so the search box behaves the way
it looks like it should: `"account executive"` is a phrase, `-apac` excludes,
`or` works. When a query parses to nothing — all punctuation, or only
stopwords — it falls back to substring matching rather than returning zero
results for a query the user can read words in.

Search resolves to ranked ids first, then those ids go into the same `where`
clause every other filter uses. That keeps stipend, batch, deadline and skill
filters in one tested place instead of duplicating them into raw SQL. The id
list is capped at `SEARCH_ID_LIMIT`.

### Recommendations

`src/server/recommendations/engine.ts` is a pure function over a profile and
a list of jobs. One rule governs it:

> **Eligibility and relevance are different questions and never mix.**

A job the user is disqualified from is **removed** and reported in
`excluded` with the blocker named — not down-ranked, which would still imply
the role is open to them. A job whose eligibility is *unknown* is kept, with
its verdict unresolved: silence from an employer is not a rejection.

Every recommendation carries `reasons`, and each reason is a fact with a
source — a skill the employer listed, a location the user chose. A job needs
at least one reason derived from the *profile*; facts true of everyone (like
"no experience required") can accompany a recommendation but never justify
one on their own, or every entry-level posting would be recommended to
everybody.

**There is no match percentage, and there will not be one.** A number implies
a calibrated model of someone's chances; what we actually have is what the
employer wrote down and what the user typed into a form. The internal score
exists only to sort, is never serialised, and has no units.

### Shelves

`GET /api/opportunities/sections` builds Explore's shelves from the same
filters Explore itself uses: Recommended for you, Recently added, Closing
soon, Remote, No experience required, Recently updated, and Internships for
your graduation batch. Each carries a `because` line stating the rule that
built it — a shelf whose selection criteria you cannot see is
indistinguishable from an ad.

Shelves with no jobs are dropped rather than rendered empty, and shelves only
appear on an unfiltered view: once someone has searched, curated rows are in
the way of what they asked for.

### Freshness

Job boards rot, and the cost of that silence lands on the applicant. So four
dates are stated rather than implied — first discovered, last seen at source,
last confirmed live, details last changed — plus a state: `fresh` (confirmed
within 3 days), `aging`, `stale` (over 14 days), `closed`.

Stale and closed listings are flagged in place. Fresh ones are shown quietly;
a green tick on every card is noise.

What this deliberately does **not** claim is that the application link was
tested. Nothing fetches employer URLs on render — that would hammer their
servers on every page view. What we know is whether the posting still appears
in its source's feed, which is a weaker and more honest claim, and the
wording says so.

### Product API

| Endpoint | What it does |
|---|---|
| `/api/auth/*` | Better Auth: sign-up, sign-in, sign-out, verify, reset |
| `GET /api/opportunities/sections` | Explore shelves, including recommendations |
| `GET /api/jobs/[id]/eligibility` | Personalised verdict for the signed-in user |
| `GET/POST/DELETE /api/alerts` | Saved searches (stored; nothing delivers them yet) |
| `GET /api/opportunities` | Filtered, paginated search; `?facets=true` adds counts |
| `GET /api/opportunities/[id]` | One listing with its full evidence-bearing intelligence |
| `GET/POST/DELETE /api/saved` | The shortlist. `?all=true` on DELETE clears it |
| `GET/POST/DELETE /api/applications` | The tracker board |
| `PATCH/DELETE /api/applications/[id]` | Stage, note, link, application date |
| `GET/PATCH/DELETE /api/me` | Profile |
| `GET /api/stats` | Catalog totals plus this session's own counts |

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
├── hooks/                    SWR data hooks + URL filter state
├── lib/
│   ├── api.ts                client API types, fetcher, display formatters
│   ├── explore-filters.ts    URL <-> filter state (pure, so it is testable)
│   ├── enums.ts              database enum <-> UI key, in one place
│   ├── types.ts              the domain model
│   ├── taxonomy.ts           types, stages, filter vocabularies
│   └── sources/              adapter contract + normaliser
├── server/
│   ├── session.ts            the anonymous session cookie
│   ├── catalog/              the read path: card/detail projections, where clause
│   ├── ingestion/ intelligence/ pipeline/
│   └── queue.ts              BullMQ scaffolding (server-only)
└── prisma/schema.prisma      the production database
```

## What works today

Every control does what it says, against whatever the catalog contains:

- **Search and filters combine.** Sixteen dimensions stack: keyword, company,
  location, type, role category, skills, mode, batch, degree, branch, stipend
  range, experience, deadline window, source, freshness, no-experience-only.
- **Filter state lives in the URL**, so any view is linkable and survives
  reload. The landing page deep-links into it.
- **Saving, tracking and your profile persist to PostgreSQL**, keyed to an
  anonymous session cookie, and start empty — no seeded board, no sample
  profile.
- **Apply and Track are separate actions.** Opening an employer's form never
  writes to your board; only pressing Track does. A board that recorded
  intentions as facts would be worse than no board.
- **The Kanban board** drags between six stages, with arrow buttons and a
  per-card menu as accessible alternatives.
- **Insights are computed entirely from your own board.** There are no
  illustrative figures on that page.
- **Global search** (`Cmd/Ctrl+K`) with keyboard navigation.
- **Theme toggle** persists with no flash on reload.
- **Apply** opens the employer's original posting in a new tab. The link is
  always the source's own and is never synthesised.
- **The detail page shows its working.** Required and preferred skills are the
  employer's words; inferred skills sit in a separately labelled block that
  says so. Every stated eligibility value is shown with the quote it came from,
  and anything the posting did not mention reads "Not stated".

## Notable decisions

**Cache Components is disabled.** It requires every dynamic read to sit behind
Suspense, which forced `/opportunities/[id]` to stream a 200 shell before
`notFound()` could run — turning every expired listing into a soft 404. For a
job board, where listings disappear constantly, correct 404s matter more than
partial prerendering. See the comment in `next.config.ts`.

**Undisclosed and unpaid never collapse.** `describeCompensation` renders
"Not disclosed" and "Unpaid" differently, and a stipend filter excludes
undisclosed listings rather than treating them as ₹0. The same rule governs
deadlines and eligibility: unknown is never a match, because showing someone a
role they cannot apply for is worse than showing them fewer roles.

**A failed request is reported, never papered over.** No view falls back to
placeholder listings when the API fails, because a fabricated job is worse
than an error message.

**Chart colours are validated, not chosen by eye.** The categorical pair passes
lightness-band, chroma-floor, colour-vision-deficiency separation and contrast
checks against each mode's surface. Dark mode has its own validated steps.

## Troubleshooting

**Every page returns 500 and sign-in says the server returned 500.** A dev
server left running from before a migration caches its schema check at
startup, so it keeps reporting tables that now exist as missing. Its log says
`BetterAuthError: Prisma schema mismatch`. Restart it:

```bash
# Next prints the PID when you try to start a second one.
taskkill /PID <pid> /F     # Windows
kill <pid>                 # macOS / Linux
npm run dev
```

Always restart `next dev` after `prisma migrate deploy`.

## Known gaps

- **The Groq integration has never completed an authenticated call.** No API
  key was available, so `verify:groq` reports SKIPPED. The live endpoint and
  its 401 path *are* verified; the success path is covered only by stubs.
- Only Greenhouse was used for end-to-end verification. The other five
  connectors are covered by the offline suite and by live fetches, but not by
  the full persist → queue → extract → API journey.
- **No email provider.** Verification and reset links are printed to the
  server log instead of sent. Every surface that mentions them says so. Set
  `EMAIL_TRANSPORT` to anything else and the app refuses to boot rather than
  silently not delivering mail.
- **Email verification is not enforced.** Sign-in works without it, because
  gating on an email nobody can receive would lock out every user. The UI
  shows an unverified banner instead.
- **No OAuth, no 2FA, no account deletion.** Email and password only.
- Notification toggles are stored in the browser and nothing delivers
  notifications yet; they are preferences for a feature that does not exist.
- No drag-and-drop reordering within a Kanban column, and no undo on delete.
- Light mode is functional but the product was designed dark-first.
- Career Buddy (the AI assistant surface) is not built.
