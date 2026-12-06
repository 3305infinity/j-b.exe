# Source coverage matrix

What is actually integrated, what is merely registered, and what cannot be
integrated without a partnership. Written against the code, not against
intentions.

**A source appearing in the registry does not mean it is integrated.** Of 25
registered sources, 6 have working connectors. The rest are recorded so the
admin dashboard can state plainly why they do not work, rather than leaving
them as silent gaps.

## Classification

| Class | Meaning |
|---|---|
| **Direct public ATS/API** | Documented, unauthenticated API intended for syndication. Implemented and fetching. |
| **Official API/feed** | Requires a key the operator supplies. Implemented, gated on configuration. |
| **Permitted public-page** | Allowed by robots/terms. *None implemented.* |
| **Discovery-only** | Finds employer career pages; never creates a listing by itself. |
| **Restricted** | Login, bot protection, or terms that forbid automated collection. |
| **Unavailable** | API discontinued, or no compliant route exists. |

## The matrix

### Direct public ATS/API — implemented

| Source | Class | Verified end to end | Boards live |
|---|---|---|---|
| Greenhouse | Direct public ATS | **Yes** — real fetch → DB → extraction → API → UI | vercel, gitlab, figma, discord |
| Lever | Direct public ATS | Connector verified by offline suite; board fetch confirmed live | cred |
| Ashby | Direct public ATS | Connector verified by offline suite; board fetch confirmed live | supabase, linear, posthog |
| SmartRecruiters | Direct public ATS | Connector verified by offline suite; board fetch confirmed live | BoschGroup |
| Workable | Direct public ATS | Connector verified by offline suite only | none registered |
| Recruitee | Direct public ATS | Connector verified by offline suite only | none registered |

Workable and Recruitee have working connectors but **no board has been
registered or fetched**, so neither has completed an end-to-end run. They are
not claimed as verified.

### Official API — implemented, gated on a key

| Source | Class | Status |
|---|---|---|
| SerpApi | Official API (discovery-only) | Implemented. Needs `SERPAPI_KEY`. Used only to find career pages; never produces a listing directly. |
| Reddit | Official API (community posts) | Implemented. Needs credentials. Community posts are leads, not listings. |

### Discovery-only

Discovery sources find an employer's career page and detect its ATS. The
listing is then fetched from that ATS. **A search snippet never becomes a
job**: `scripts/ingest.ts --discover <url>` probes the detected board and
only registers it if the board responds with real postings.

### Restricted — not implemented, and will not be bypassed

| Source | Why |
|---|---|
| LinkedIn | No public listings API. Terms prohibit automated collection. |
| Indeed | Publisher API retired for new applicants. Site is bot-protected. |
| Glassdoor | No public listings API. |
| Naukri | Commercial licence via Info Edge. Site bot-protected, terms prohibit scraping. |
| Hirist | Info Edge group, same posture as Naukri. |
| Foundit (ex-Monster India) | No public API; enterprise data products only. |
| Instahyre | Listings require login; terms prohibit automated extraction. |
| Cutshort | Authenticated listings only, no documented partner API. |
| Apna | Mobile-first; listings served through authenticated app endpoints. |
| Internshala | Cloudflare bot protection; terms prohibit automated collection. |
| Unstop | No public listings API; needs a partnership. |
| HackerEarth | Public API covers assessments, not a job/challenge feed. |
| HackerRank | APIs are per-customer and authenticated. |
| AccioJob | No public API. |
| HiringCafe | Aggregator with no public API — the underlying ATS boards are the better route anyway. |

None of these are bypassed. No CAPTCHA solving, no credential stuffing, no
scraping behind a login.

### Unavailable

| Source | Why |
|---|---|
| Wellfound (ex-AngelList Talent) | The public AngelList API was discontinued. Partner programme only. |

## The India-first problem, stated plainly

This is the central limitation and it is structural, not a bug.

The implemented connectors are **applicant-tracking systems**. Public ATS APIs
are overwhelmingly used by US and European tech companies. Every Indian
platform that actually carries fresher and internship volume — Internshala,
Naukri, Foundit, Apna, Instahyre, Cutshort, Hirist, Freshersworld — is
restricted, and none exposes a permitted public feed.

So the catalog can reach Indian *offices of global companies* through these
ATS boards, but it cannot currently reach Indian fresher and internship
listings at all. Showing a thin, honestly-labelled catalog is the correct
behaviour here; manufacturing listings to look populated is not.

The realistic routes, in order of value:

1. **Internshala data partnership** — the single highest-value unlock for a
   student-facing product in India.
2. **Freshersworld** — fresher-focused; evaluate whether a permitted feed exists.
3. **More Indian ATS boards** — Indian startups do use Lever, Greenhouse and
   Ashby. `--discover` finds them one company at a time; that is slow but
   entirely compliant, and it is how `cred` was added.

## Verification status

"Verified end to end" means: fetched from the live source, normalised,
persisted to PostgreSQL, queued through Redis, extracted, and read back
through the product API.

| Connector | Live fetch | Persisted | Extracted | Served by API |
|---|---|---|---|---|
| Greenhouse | yes | yes | yes | yes |
| Lever | yes | yes | yes | yes |
| Ashby | yes | yes | yes | yes |
| SmartRecruiters | yes | yes | yes | yes |
| Workable | no | no | no | no |
| Recruitee | no | no | no | no |
| SerpApi | not run (no key) | — | — | — |
| Reddit | not run (no credentials) | — | — | — |
