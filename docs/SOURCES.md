# Source coverage matrix

What is actually integrated, what is merely registered, and what cannot be
integrated without a partnership. Written against the code and against live
probes, not against intentions.

**A source appearing in the registry does not mean it is integrated.** Of 27
registered sources, 8 have working connectors. The rest are recorded so the
admin dashboard can state plainly why they do not work, rather than leaving
them as silent gaps.

## Classification

| Class | Meaning |
|---|---|
| **Direct public API** | Documented or openly served, unauthenticated, intended for public consumption. Implemented and fetching. |
| **Official API/feed** | Requires a key the operator supplies. Implemented, gated on configuration. |
| **Feasible** | A permitted route exists and is understood; not yet built. |
| **Partnership-required** | Data exists but needs a licence or agreement. |
| **Discovery-only** | Finds employer pages; never creates a listing by itself. |
| **Restricted** | Login, bot protection, or terms that forbid automated collection. |
| **Unavailable** | API discontinued, or no compliant route exists. |

---

## A. Integrated and verified end to end

| Source | Categories | Region | Access | Deadline? | Original URL | Boards live |
|---|---|---|---|---|---|---|
| **Greenhouse** | Jobs, internships | Global | Public JSON API | rarely | yes | vercel, gitlab, figma, discord |
| **SmartRecruiters** | Jobs, internships | Global | Public JSON API | rarely | yes | BoschGroup |
| **Ashby** | Jobs, internships | Global | Public JSON API | rarely | yes | supabase, linear, posthog |
| **Lever** | Jobs, internships | Global | Public JSON API | rarely | yes | cred |
| **Devpost** | Hackathons, competitions | Global | Public JSON API | **often** | yes | open |
| **Devfolio** | Hackathons | **India-first** | Public JSON API | **yes** | yes | application_open |
| **Remotive** | Remote jobs | Global | Public JSON API | no | yes | all |

**Remotive** is new. Its terms are published inside the payload and are
specific: link back to the Remotive URL, credit Remotive as the source, do
not republish onward, do not gate listings behind signup, and request at
most four times a day. All five are met — the apply link is theirs,
attribution shows on every card, browsing is public, and the sync interval
is set to 360 minutes precisely because four a day is a condition of access
rather than a tuning choice. Their public feed currently holds 14 jobs in
total; that is the whole feed, not a paging limit.

**Devpost and Devfolio** and are the first non-job
connectors. Hackathons, buildathons and competitions were all at exactly
zero before them: the six ATS connectors are job boards and structurally
cannot carry anything else.

They also fixed a side effect nobody asked about. "Closing soon" had never
once produced a shelf, because ATS postings almost never state a deadline.
Hackathons always do, so the shelf works now for the first time.

Devfolio is the India-first one and is why both are integrated rather than
whichever was easier: Devpost's catalogue is overwhelmingly US and European,
while Devfolio carries the Indian student hackathon circuit.

### Implemented but never fetched

| Source | Why not verified |
|---|---|
| Workable | Connector verified offline; no board registered, so no end-to-end run |
| Recruitee | Same |

Neither is claimed as working.

### Official API, gated on a key

| Source | Categories | Status |
|---|---|---|
| SerpApi | Discovery only | Implemented. Needs `SERPAPI_KEY`. Finds career pages; never produces a listing directly. |
| Reddit | Community posts | Implemented. Needs credentials. Posts are leads, not listings. |

---

## B. Feasible, not yet built

Ordered by value per unit of effort.

| Source | Categories | Region | Access method | Deadline? | Effort | Note |
|---|---|---|---|---|---|---|
| **More ATS boards** | Jobs, internships | **India** | Existing connectors | rarely | **trivial** | Highest value available. Indian startups do use Lever, Greenhouse and Ashby. `--discover <careers-url>` probes and registers one at a time. This is how `cred` was added. No new code at all. |
| Devpost `upcoming` | Hackathons | Global | Already built | often | trivial | Register a second board; the connector takes a status filter |
| Devfolio `upcoming` | Hackathons | India | Already built | yes | trivial | Same |
| University research pages | Research | India | Per-institution HTML, permitted | varies | high | No common format. Each institute is its own small connector. Low reuse, but real listings. |
| Government scholarship portals | Scholarships | India | `scholarships.gov.in` and state portals | yes | high | Public data, no API. Would need permitted page extraction per portal. |

---

## C. Partnership-required

Data exists and is valuable; access needs an agreement. Listed in the order
worth pursuing.

| Source | Categories | Region | Why |
|---|---|---|---|
| **Internshala** | Internships, fresher jobs | India | The single highest-value unlock for a student product in India. Cloudflare bot protection; terms prohibit automated collection. |
| **Naukri / Hirist** | Jobs | India | Commercial licence via Info Edge. Site bot-protected. |
| **Foundit** (ex-Monster India) | Jobs | India | Enterprise data products only. |
| Unstop | Hackathons, competitions, scholarships | India | Covers three of our weak categories at once. No public API; needs a partnership. |
| Buddy4Study | Scholarships | India | Largest Indian scholarship aggregator. No public API. |
| Apna | Jobs | India | Mobile-first; listings served through authenticated app endpoints. |
| Instahyre | Jobs | India | Listings require login. |
| Cutshort | Jobs | India | Authenticated listings only. |
| MLH | Hackathons | Global | Behind Cloudflare. Probed and confirmed inaccessible. |

---

## D. Restricted — not implemented, and will not be bypassed

| Source | Why |
|---|---|
| LinkedIn | No public listings API. Terms prohibit automated collection. |
| Indeed | Publisher API retired for new applicants. Bot-protected. |
| Glassdoor | No public listings API. |
| HackerEarth | Public API covers assessments, not a challenge feed. |
| HackerRank | APIs are per-customer and authenticated. |
| AccioJob | No public API. |
| HiringCafe | Aggregator with no public API — the underlying ATS boards are the better route. |

No CAPTCHA solving, no credential stuffing, no scraping behind a login.

---

## E. Unavailable

| Source | Why |
|---|---|
| Wellfound (ex-AngelList Talent) | The public AngelList API was discontinued. Partner programme only. |

---

## Link verification

Every listing's application URL is checked in the background — never on
render, which would fire an outbound request per card per page view.

The verdict is deliberately not a boolean, because an HTTP 200 is not proof.
Expired postings on every ATS here redirect to a careers index or the
company's board root and answer 200 from there; calling those verified would
attach a confident tick to a dead link.

| Verdict | Meaning |
|---|---|
| `OK` | Reaches a page that still looks like this posting |
| `REDIRECTED` | Resolved, but climbed to an index or site root — probably taken down |
| `DEAD` | 4xx or 5xx |
| `UNREACHABLE` | DNS failure, timeout, reset — we could not tell |
| `BLOCKED` | Refused by bot protection — we could not tell |
| `PENDING` | Not checked yet, and says so |

Only `DEAD` and `REDIRECTED` warn the user. `BLOCKED` and `UNREACHABLE` mean
we failed to check, and warning on those would train people to ignore the
warning — which would waste the real ones.

Runs hourly through BullMQ in bounded batches, oldest-unchecked first, with
each result written as it completes so an interrupted run keeps its work.

## Honest category coverage

Measured from the live database, not from the registry.

| Category | Listings | Where they come from |
|---|---|---|
| Full-time | 2063 | ATS boards |
| Internship | 221 | ATS boards |
| Part-time | 65 | ATS boards |
| **Hackathon** | **79** | **Devpost + Devfolio** |
| **Buildathon** | **2** | **Devpost + Devfolio** |
| Program | 9 | Incidental, from ATS boards |
| Research | 5 | Incidental, from ATS boards |
| Competition | 0 | — |
| Scholarship | 0 | — |
| Fellowship | 0 | — |

**Scholarships and fellowships remain at zero**, and no implemented
connector can supply them. Every Indian scholarship aggregator is either
bot-protected or requires a licence. The honest routes are a Buddy4Study or
Unstop partnership, or per-portal extraction from government sites where
terms permit — both real work, neither a quick integration.

**Research and programs are incidental**, not covered: those nine and five
listings are ATS postings that happened to be classified that way. A real
research category needs university pages, which have no common format.

---

## The India-first problem

The implemented job connectors are **applicant-tracking systems**, and public
ATS APIs skew heavily to US and European companies. Every Indian platform
carrying fresher and internship volume is restricted.

Hackathons are now the exception and the proof that it is solvable: Devfolio
gave genuine Indian student coverage immediately, because it exposes a public
endpoint and its robots policy permits it.

The routes that remain, in order:

1. **Internshala partnership** — internships and fresher jobs, the biggest gap.
2. **Unstop partnership** — covers hackathons, competitions *and* scholarships.
3. **Indian ATS boards via `--discover`** — slow, entirely compliant, needs no new code.
