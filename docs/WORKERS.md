# Running the workers

The web app and the workers are two different kinds of process, and the
difference is not a deployment preference — it is why the workers cannot
live on Vercel.

A Vercel function is invoked by a request and is killed when that request
is answered. A BullMQ worker holds a blocking connection to Redis and
waits for jobs that may arrive minutes later; a sync of a large board runs
for twenty minutes. There is no request to hang that off. Serverless is
the wrong shape for this, not merely a worse one.

So: **the Next.js app deploys to Vercel; the worker runs somewhere
always-on.** They share a database and a Redis instance, and nothing else.

## What the worker process does

One process, eleven workers, all over the same Redis:

| Worker | Queue | Does |
|---|---|---|
| ingestion | `ingestion` | Pulls listings for one source, then queues extraction for whatever now needs it |
| intelligence | `intelligence` | Extracts structured data from a batch of listings |
| sweep | `extraction-sweep` | Finds listings still needing extraction and queues them |
| expiry | `expiry` | Moves past-deadline listings to `EXPIRED`, daily |
| link-check | `link-check` | Verifies application links, hourly, in bounded batches |
| discovery | `discovery` | Finds new career pages (only when its API keys are set) |
| alert-scan | `alert-scan` | Runs saved searches for one frequency band |
| match-scan | `match-scan` | New-match scan, and the daily/weekly digest |
| deadlines | `deadline-reminders` | "Closes in 3 days" on saved and applied listings |
| follow-ups | `weekly-wrapped` | Nudges applications that have sat in one stage |
| delivery | `notification-delivery` | Sends whatever is `PENDING`, and retries what failed |

It also registers the schedulers on startup, reaps runs left `RUNNING` by
a process that died, and logs queue depth on a heartbeat.

### Notifications: why producing and sending are separate queues

A producer's job is finished once it has written a `Notification` row. The
`notification-delivery` worker is the only one that touches the network.

That split is what makes retries safe. If sending were part of producing,
a mail server being down would cause the whole *decision* to be recomputed
— re-walking every user, re-querying the catalogue — and the retry would
depend on that recomputation reaching the same conclusion. As it stands, a
failed send retries only the send.

Two further guarantees sit underneath:

* **`Notification.dedupeKey` is unique and derived from the event.** Two
  runs that observe the same thing produce the same key, so a retried or
  overlapping producer writes nothing. Keys never contain a timestamp or a
  random id.

* **A delivery is claimed before it is sent.** `deliverPending` increments
  `attempts` with a conditional update and only sends if that update
  matched. Two workers racing cannot both send the same message.

A delivery that exhausts `NOTIFICATION_MAX_ATTEMPTS` is marked `FAILED`
and left in place, so the failure stays visible rather than vanishing.
A channel the user has switched off is marked `SKIPPED`, which is why
"I never got that" has an answer in the database.

Running a second worker process is safe and is how you scale: BullMQ
hands each job to exactly one worker, and the locks are held in Redis.

## Recommended deployment

Anything that keeps a process alive and restarts it works. The one
requirement is an **automatic restart policy**, because the process
deliberately exits rather than continuing in an unknown state.

### systemd

```ini
# /etc/systemd/system/jbfinder-worker.service
[Unit]
Description=J*B Finder worker
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/srv/jbfinder
EnvironmentFile=/etc/jbfinder/worker.env
ExecStart=/usr/bin/npm run worker

# The process exits non-zero on a fault it cannot reason about.
# This is what turns that into a recovery.
Restart=always
RestartSec=10

# Give in-flight jobs time to finish before SIGKILL. Must exceed
# WORKER_SHUTDOWN_MS so the graceful path is the one that runs.
KillSignal=SIGTERM
TimeoutStopSec=60

StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

```bash
systemctl enable --now jbfinder-worker
journalctl -u jbfinder-worker -f
```

### Docker Compose

```yaml
services:
  worker:
    build: .
    command: npm run worker
    env_file: .env.worker
    restart: always
    stop_grace_period: 60s
```

### Railway / Render / Fly.io

Create a **second service** from the same repository, with the start
command `npm run worker` and no public port. These platforms restart a
crashed process by default. Set the same environment variables as the web
service, plus `REDIS_URL`.

Do not use a cron trigger or a scheduled function to drive ingestion
instead. That reintroduces exactly the problem this replaces: no retry
across invocations, no lock, no stall recovery, and a hard timeout in the
middle of a long sync.

## Environment variables

Required:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres. Use the session pooler on hosted Postgres — see DEPLOYMENT.md. |
| `REDIS_URL` | The queue. Without it the worker exits immediately and tells you to use `npm run ingest`. |
| `INGESTION_STORE` | Set to `prisma`. Without it the worker writes to an in-memory store and persists nothing. |

Tuning, all optional, with the defaults in effect if unset:

| Variable | Default | Purpose |
|---|---|---|
| `QUEUE_PREFIX` | `jbfinder` | Redis key namespace. Change it to run staging against the same Redis. |
| `DATABASE_POOL_MAX` | `5` | Postgres connections per process. Hosted Postgres often caps total clients — Supabase allows 15 — so raising this with several workers will exhaust the cap. |
| `INGESTION_CONCURRENCY` | `2` | Parallel source syncs. Higher mostly buys rate limiting from the sources. |
| `INTELLIGENCE_CONCURRENCY` | `2` | Parallel extraction batches. |
| `QUEUE_ATTEMPTS` | `3` | Attempts per job before it is permanently failed. |
| `QUEUE_BACKOFF_MS` | `30000` | Base delay for exponential backoff between attempts. |
| `WORKER_LOCK_MS` | `300000` | How long a job's lock lasts. Must exceed the slowest realistic job, or a running job is treated as stalled and executed twice. |
| `WORKER_STALLED_INTERVAL_MS` | `30000` | How often to look for stalled jobs. |
| `WORKER_MAX_STALLED` | `2` | How often a job may be reclaimed before being failed. |
| `WORKER_SHUTDOWN_MS` | `30000` | Grace period for in-flight jobs on SIGTERM. |
| `WORKER_HEARTBEAT_MS` | `300000` | Queue-depth log interval. |
| `WORKER_REAP_MS` | `1800000` | How often to close out runs stuck in `RUNNING`. |
| `EXTRACTION_SWEEP_MS` | `600000` | How often to look for listings needing extraction. |
| `EXTRACTION_BATCH_SIZE` | `50` | Listings per queued extraction batch. |
| `EXTRACTION_MAX_BATCHES` | `20` | Batches queued per sweep. |
| `EXTRACTION_MAX_PENDING` | `40` | Sweeps stop queueing above this many pending batches, so a backlog cannot be queued repeatedly. |

Optional capabilities — absent keys disable the feature rather than
failing: `SERPAPI_KEY`, `REDDIT_CLIENT_ID` / `REDDIT_CLIENT_SECRET`
(discovery), `GROQ_API_KEY` / `ANTHROPIC_API_KEY` (LLM gap-filling).

## Why the process exits instead of recovering in place

On an unhandled rejection or uncaught exception the worker shuts down and
exits non-zero. That looks like fragility and is the opposite.

The queue, not the process, owns the work. A job that was in flight keeps
its lock; when that lock expires another worker reclaims it and runs it
again. Nothing is lost by exiting. What *is* lost by catching everything
and carrying on is any knowledge of what state the process is in — and a
worker that is half-broken but still holding locks is much harder to
diagnose than one that died and came back.

This is verified rather than asserted: `npm run verify:workers` kills a
worker while it holds a job and checks that another worker picks that job
up and completes it.

## Operating it

```bash
npm run queues              # depths, schedulers, recent failures
npm run queues -- --failed  # failed jobs with their reasons
npm run queues -- --sweep   # queue an extraction sweep immediately
npm run queues -- --retry   # retry every failed job
npm run verify:workers      # drive real failures and check recovery
```

`GET /api/admin/health` reports the same queue depths and recent failures
alongside per-source state, and flags runs stuck in `RUNNING`.

### If extraction is behind

Check `npm run queues` first. Three different conditions look alike from
the outside:

- **`intelligence` waiting is high** — the worker is behind, not broken.
  Raise `INTELLIGENCE_CONCURRENCY`, or wait.
- **`intelligence` is empty and listings are unextracted** — nothing is
  producing work. Confirm `extraction-sweep` appears under Schedulers;
  if it does not, the worker has not started since the scheduler was
  added. Starting it registers the scheduler.
- **`failed` is climbing** — read the reasons with `--failed`. Database
  unreachability shows up here as `Can't reach database server`, which is
  what retries now absorb.
