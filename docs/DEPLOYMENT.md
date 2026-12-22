# Deployment

## The Prisma client must be generated on the build host

`@prisma/client` ships as a stub. The real client — the one that actually
exports `PrismaClient` and `Prisma` — is written into `node_modules` by
`prisma generate`, and `node_modules` is not committed.

Without that step a hosted build fails in a way that looks unrelated to
Prisma:

```
Module '"@prisma/client"' has no exported member 'PrismaClient'
Parameter 'row' implicitly has an 'any' type        (× 20 more)
```

The second error is a cascade from the first. With no generated types,
every `findMany` returns `any[]`, so every `row` parameter loses its type
and `noImplicitAny` reports each one. Chasing those individually would be
chasing symptoms.

Generation needs no database: it reads `prisma/schema.prisma` only, so it
works at build time with no `DATABASE_URL` set.

It is wired in **two** places, deliberately:

| Hook | Runs when | Why it is not enough on its own |
|---|---|---|
| `postinstall` | after `npm install` / `npm ci` | Skipped entirely if the host installs with `--ignore-scripts`, or if a platform's Install Command is overridden. |
| `build` | every build, always | Only reached if the platform actually runs `npm run build`. |

Belt and braces, because the two failure modes are disjoint. A host that
skips install scripts still generates during the build; a host with a
warm `node_modules` still generates during the build. The duplicate run
costs under a second — `prisma generate` is idempotent.

`vercel.json` pins `buildCommand` to `npm run build` so that a Build
Command set in the Vercel dashboard cannot quietly bypass the build
script. Settings in `vercel.json` take precedence over dashboard
settings, which is the point: the build is defined in the repo, where it
can be reviewed, not in a web form nobody can diff.

## Environment variables

Required for the app to serve data:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres. Use the **session pooler** on a hosted Postgres, not the direct host — see below. |
| `BETTER_AUTH_SECRET` | 32+ characters. The app refuses to boot in production without it. |
| `BETTER_AUTH_URL` | The deployed origin, e.g. `https://jbfinder.vercel.app`. Verification and reset links are built from it. |

Optional:

| Variable | Default | Purpose |
|---|---|---|
| `REDIS_URL` | — | Without it the queue is disabled and ingestion runs inline. |
| `INGESTION_STORE` | — | Set to `prisma` to persist. Unset uses in-memory stores. |
| `DATABASE_POOL_MAX` | 5 | Per-process connection cap. See below. |
| `AUTH_SIGNIN_MAX` / `AUTH_SIGNUP_MAX` | 5 / 10 | Rate-limit ceilings. Raise on a test host; they cannot be switched off. |
| `AUTH_SIGNUP_WINDOW` | 600 | Seconds. Also the longest a refused sign-up waits — the form shows the real remaining time from `X-Retry-After`. |

## Supabase: use the pooler, and bound the pool

Two traps, both of which cost a working deployment:

**The direct host is IPv6-only.** `db.<ref>.supabase.co` has no A record.
A network without IPv6 can never reach it. Use the session pooler instead:

```
postgresql://postgres.<ref>:<password>@aws-1-<region>.pooler.supabase.com:5432/postgres
```

Session mode (port 5432), not transaction mode (6543): `prisma migrate`
needs session state and advisory locks that PgBouncer's transaction mode
does not provide.

**The pooler allows 15 clients for the whole project.** The web app and each
worker open their own pool, so an unbounded pool in any one of them starves
the rest with `EMAXCONNSESSION`. `DATABASE_POOL_MAX` defaults to 5, which
leaves room for three processes.

A brief shortage no longer reaches the user. The Prisma client retries twice,
at roughly 250ms and 750ms, but only for failures that happened *before* a
statement was sent — the pooler refusing a connection, or our own pool timing
out trying to hand one over. A connection that dropped mid-statement is not
replayed, because a lost `COMMIT` acknowledgement cannot be told apart from a
successful one; nor is a transaction. See `src/server/db-retry.ts` and
`npm run verify:db-retry`.

Retries raise the ceiling, they do not move it: if the budget is genuinely
exhausted for more than a second, requests still fail, and the fix is fewer
processes or a bigger plan. The usual cause of a *stuck* budget is a process
killed with `taskkill /F` or `kill -9`, which never sends a FIN, so the pooler
keeps counting the slot until a keepalive expires. Stop workers with Ctrl-C or
SIGTERM, which closes the pool on the way out.

## Running the recurring work without a resident worker

The worker needs a host that is always on, and an always-on host is the
one thing in this stack with no free tier. Four of its jobs do not
actually need it: `ingest`, `drain`, `links` and `--expire` drive the
engine directly and never touch Redis, which means a scheduled GitHub
Actions runner can do them. On a **public** repository, standard runners
are free with no minute allowance to exhaust.

```
.github/workflows/ingest.yml       every 3h   :17 past   (IST 05:47, 08:47, …)
.github/workflows/extract.yml      every 6h   :43 past   (IST 07:13, 13:13, …)
.github/workflows/link-check.yml   daily      21:30 UTC  (IST 03:00)
.github/workflows/maintenance.yml  weekly     Sun 04:12 UTC (IST Sun 09:42)
```

Each carries a concurrency group, a `workflow_dispatch` trigger, a bounded
`timeout-minutes`, and a step summary. None sets `REDIS_URL`.

### The switch you must not forget

Set **`SCHEDULER_OWNER=actions`** wherever the worker runs, before
enabling the crons. Otherwise the worker's own BullMQ schedulers keep
running on their intervals *as well as* the workflows, every board is
synced twice, and nothing in either log says so.

`npm run verify:budget` checks that the workflows and the ownership
switch agree.

### What Actions cannot take over

Notification delivery, alert scans and match scans. They are queue
consumers with no CLI entry point, and a three-hourly cron is not an
"instant" alert in any case. **With no worker running, those features do
not run** — the rest of the product is unaffected. Keep the worker if you
need them; the brief for the rest of the stack is unchanged either way.

### Two things that make a cron go quiet

1. **Scheduled workflows are disabled after 60 days without repository
   activity** on a public repo. Nothing fails; runs simply stop appearing.
2. GitHub documents that `schedule` is delayed under load, that "high load
   times include the start of every hour", and that queued jobs may be
   dropped. Every cron here is deliberately offset from the hour.

Run `npm run ops:status` to see when each kind of work last succeeded. It
exits non-zero on a real problem, so a workflow can use it as a gate.

## Workers run separately from the web process

`npm run worker` starts ingestion, expiry, discovery, intelligence and
link-check consumers. It is a long-running process and does not belong in
the Next.js server — deploy it as its own service (a container, a Railway
or Fly process, a VM) with the same environment.

Serverless hosts cannot run it: the workers are long-lived and BullMQ holds
an open Redis connection. A deployment without a worker still serves
everything already in the database; it simply stops discovering new
listings.

## Migrations

```bash
npx prisma migrate deploy
```

Run before the first boot against a new database, and after any deploy that
adds a migration. **Restart `next dev` afterwards** — Better Auth caches its
schema check at startup, so a dev server left running across a migration
keeps reporting tables that now exist as missing, and fails every request.
