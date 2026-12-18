/**
 * The highlight ranking system, verified against its own rules.
 *
 *     npx tsx --conditions=react-server scripts/verify-highlights.ts
 *
 * Every scorer here is a pure function, so this needs no database and no
 * network. That is the reason they were written as pure functions: a
 * ranking rule you cannot assert on with a literal is a ranking rule nobody
 * will ever check again.
 *
 * The emphasis is on the claims the system makes about the world — that a
 * prize was stated, that an organiser is corroborated, that a listing is
 * open — because those are the ones that are expensive to get wrong.
 */
import "dotenv/config";

import {
  isHighPrize,
  statedPrize,
  HIGH_PRIZE_THRESHOLD,
} from "../src/server/highlights/prize";
import {
  recognitionFrom,
  RECOGNITION_CONFIG,
  UNKNOWN_RECOGNITION,
} from "../src/server/highlights/recognition";
import {
  exclusionFor,
  FEATURED_THRESHOLD,
  RECENT_DAYS,
  scoreHackathon,
  scoreInternship,
  scoreListing,
  strategyFor,
} from "../src/server/highlights/score";
import { trendingScore, TRENDING_CONFIG } from "../src/server/highlights/trending";
import type { RecognitionSignal, ScoreInput } from "../src/server/highlights/types";
import { formatCount } from "../src/server/engagement/counts";
import { dayKey } from "../src/server/engagement/store";

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

const NOW = new Date("2026-12-18T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const daysAhead = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

const CORROBORATED: RecognitionSignal = recognitionFrom({
  distinctSources: 3,
  liveListings: 40,
  daysPresent: 200,
  hasOwnDomain: true,
  curated: true,
});

const ESTABLISHED: RecognitionSignal = recognitionFrom({
  distinctSources: 1,
  liveListings: 9,
  daysPresent: 90,
  hasOwnDomain: true,
  curated: false,
});

function input(patch: Partial<ScoreInput> = {}): ScoreInput {
  return {
    id: "op-1",
    title: "Software Engineering Intern",
    type: "INTERNSHIP",
    companyName: "Example Labs",
    country: "India",
    location: "Bengaluru, India",
    mode: "ONSITE",
    postedAt: daysAgo(2),
    createdAt: daysAgo(2),
    deadline: null,
    lifecycle: "ACTIVE",
    publication: "PUBLISHED",
    linkStatus: "OK",
    applicationUrl: "https://example.com/jobs/1",
    compensationKind: "paid",
    compensationRaw: "INR 50,000 per month",
    descriptionText: "Work on the platform team.".padEnd(300, " "),
    gradBatches: [2027],
    degrees: ["B.Tech"],
    skills: ["typescript", "postgres"],
    recognition: CORROBORATED,
    ...patch,
  };
}

function hackathon(patch: Partial<ScoreInput> = {}): ScoreInput {
  return input({
    id: "hack-1",
    title: "Winter Build Challenge",
    type: "HACKATHON",
    compensationKind: null,
    compensationRaw: null,
    deadline: daysAhead(14),
    descriptionText:
      "A 48 hour build sprint. Prize pool of ₹5,00,000 across three tracks. ".padEnd(300, "x"),
    ...patch,
  });
}

/* ------------------------------------------------------------------ *
 * 1. The prize parser — the factor most able to invent a fact
 * ------------------------------------------------------------------ */

function prizes() {
  section("A prize counts only when the listing states one");

  check(
    "an Indian prize pool is read, including lakh grouping",
    statedPrize("Prize pool of ₹5,00,000 for winners")?.amount === 500_000,
    String(statedPrize("Prize pool of ₹5,00,000 for winners")?.amount),
  );
  check(
    "a dollar prize is read",
    statedPrize("Total prizes worth $10,000")?.amount === 10_000,
  );
  check(
    "an ISO code before the amount is read",
    statedPrize("Winner receives INR 25000")?.amount === 25_000,
  );
  check(
    "an ISO code after the amount is read",
    statedPrize("A reward of 2500 USD awaits")?.amount === 2_500,
  );
  check(
    "shorthand multipliers are expanded",
    statedPrize("Prize pool: ₹2L")?.amount === 200_000,
    String(statedPrize("Prize pool: ₹2L")?.amount),
  );
  check(
    "crore is expanded",
    statedPrize("Grand prize of ₹1 crore")?.amount === 10_000_000,
    String(statedPrize("Grand prize of ₹1 crore")?.amount),
  );

  check(
    "the currency is kept, never assumed",
    statedPrize("Prize pool of ₹5,00,000")?.currency === "INR" &&
      statedPrize("Prize pool of $5,000")?.currency === "USD",
  );
  check(
    "the matched text is returned verbatim as the evidence",
    statedPrize("Prize pool of ₹5,00,000 total")?.raw === "₹5,00,000",
    statedPrize("Prize pool of ₹5,00,000 total")?.raw,
  );

  /* The refusals, which matter more than the matches. */
  check(
    "a bare number near 'prize' is NOT a prize — no currency stated",
    statedPrize("Prize pool of 500000") === null,
  );
  check(
    "a currency amount with no prize word is NOT a prize",
    statedPrize("Travel budget of ₹5,00,000 is available") === null,
  );
  check(
    "a registration fee is never read as a prize",
    statedPrize("Registration fee ₹500. Prizes announced later.") === null,
    JSON.stringify(statedPrize("Registration fee ₹500. Prizes announced later.")),
  );
  check(
    "a stipend is not a prize",
    statedPrize("Stipend of ₹50,000 per month for the winner's internship") === null,
    JSON.stringify(statedPrize("Stipend of ₹50,000 per month for the winner's internship")),
  );
  check(
    "a prize word cannot reach across a long gap to claim a number",
    statedPrize(`Prizes will be announced. ${"filler ".repeat(30)} We raised $5,000,000.`) === null,
  );
  check(
    "empty and null text yield nothing",
    statedPrize("") === null && statedPrize(null) === null && statedPrize(undefined) === null,
  );
  check(
    "the largest stated tier wins, since that is the headline pool",
    statedPrize("First prize ₹1,00,000, second prize ₹50,000")?.amount === 100_000,
  );

  section("High-prize is a per-currency judgement, never a bare number");

  check(
    "₹1,00,000 clears the rupee threshold",
    isHighPrize({ amount: 100_000, currency: "INR", raw: "₹1,00,000" }),
  );
  check(
    "₹50,000 does not",
    !isHighPrize({ amount: 50_000, currency: "INR", raw: "₹50,000" }),
  );
  check(
    "$5,000 clears the dollar threshold, which is far lower in digits",
    isHighPrize({ amount: 5_000, currency: "USD", raw: "$5,000" }),
  );
  check(
    "50,000 of an unlisted currency is never called high — no exchange rate is guessed",
    !isHighPrize({ amount: 50_000, currency: "XOF", raw: "50000 XOF" }),
  );
  check(
    "no prize is not a high prize",
    !isHighPrize(null),
  );
  check(
    "every threshold currency is a real ISO code",
    Object.keys(HIGH_PRIZE_THRESHOLD).every((c) => /^[A-Z]{3}$/.test(c)),
  );
}

/* ------------------------------------------------------------------ *
 * 2. Recognition — corroboration, never invented reputation
 * ------------------------------------------------------------------ */

function recognition() {
  section("Organiser recognition is corroboration, and says so");

  const many = recognitionFrom({
    distinctSources: RECOGNITION_CONFIG.corroboratingSources,
    liveListings: 1,
    daysPresent: 1,
    hasOwnDomain: false,
    curated: false,
  });
  check(
    "two independent sources corroborate an organisation",
    many.tier === "corroborated",
    many.tier,
  );
  check(
    "and the evidence names the number of sources",
    many.evidence[0].includes("independent sources"),
    many.evidence[0],
  );

  const curated = recognitionFrom({
    distinctSources: 1,
    liveListings: 1,
    daysPresent: 1,
    hasOwnDomain: false,
    curated: true,
  });
  check(
    "a human-reviewed list corroborates on its own",
    curated.tier === "corroborated",
  );

  const footprint = recognitionFrom({
    distinctSources: 1,
    liveListings: RECOGNITION_CONFIG.establishedListings,
    daysPresent: 1,
    hasOwnDomain: false,
    curated: false,
  });
  check(
    "a real hiring footprint reaches established, not corroborated",
    footprint.tier === "established",
    footprint.tier,
  );

  const longevity = recognitionFrom({
    distinctSources: 1,
    liveListings: 1,
    daysPresent: RECOGNITION_CONFIG.establishedDays,
    hasOwnDomain: false,
    curated: false,
  });
  check(
    "sustained presence alone reaches established",
    longevity.tier === "established",
  );

  const nothing = recognitionFrom({
    distinctSources: 1,
    liveListings: 1,
    daysPresent: 0,
    hasOwnDomain: false,
    curated: false,
  });
  check(
    "a single fresh listing from one source is unverified",
    nothing.tier === "unverified",
    nothing.tier,
  );
  check(
    "and says plainly that it is not corroborated",
    nothing.evidence[0].includes("not corroborated"),
    nothing.evidence[0],
  );
  check(
    "an organisation we know nothing about is unverified, never assumed good",
    UNKNOWN_RECOGNITION.tier === "unverified",
  );

  check(
    "a well-funded unknown startup cannot out-rank on reputation alone — there is no tier above corroborated",
    !["renowned", "top", "famous", "tier-1"].includes(CORROBORATED.tier),
    CORROBORATED.tier,
  );
}

/* ------------------------------------------------------------------ *
 * 3. Exclusions — what may never be shown as an active highlight
 * ------------------------------------------------------------------ */

function exclusions() {
  section("Closed, expired and broken listings are never highlighted");

  check(
    "an open published listing is not excluded",
    exclusionFor(input(), NOW) === null,
  );
  check(
    "a CLOSED listing is excluded",
    exclusionFor(input({ lifecycle: "CLOSED" }), NOW) !== null,
    exclusionFor(input({ lifecycle: "CLOSED" }), NOW) ?? "",
  );
  check(
    "an EXPIRED listing is excluded",
    exclusionFor(input({ lifecycle: "EXPIRED" }), NOW) !== null,
  );
  check(
    "a past deadline excludes, however good the rest of the listing is",
    exclusionFor(input({ deadline: daysAgo(1) }), NOW) !== null,
    exclusionFor(input({ deadline: daysAgo(1) }), NOW) ?? "",
  );
  check(
    "a future deadline does not exclude",
    exclusionFor(input({ deadline: daysAhead(1) }), NOW) === null,
  );
  check(
    "a DRAFT listing is excluded",
    exclusionFor(input({ publication: "DRAFT" }), NOW) !== null,
  );
  check(
    "a known-dead application link excludes",
    exclusionFor(input({ linkStatus: "DEAD" }), NOW) !== null,
  );
  check(
    "a non-http application URL excludes",
    exclusionFor(input({ applicationUrl: "mailto:jobs@example.com" }), NOW) !== null,
  );
  check(
    "an unchecked link does NOT exclude — PENDING is not evidence of a problem",
    exclusionFor(input({ linkStatus: "PENDING" }), NOW) === null,
  );

  const closed = scoreInternship(input({ lifecycle: "CLOSED" }), NOW);
  check(
    "an excluded listing scores zero so it cannot out-rank anything",
    closed.score === 0 && closed.excluded !== null,
    `score=${closed.score}`,
  );
  check(
    "and is never labelled Featured",
    !closed.labels.includes("featured"),
  );
}

/* ------------------------------------------------------------------ *
 * 4. Hackathon strategy
 * ------------------------------------------------------------------ */

function hackathons() {
  section("Hackathon scoring");

  const strong = scoreHackathon(hackathon(), NOW);
  check(
    "a corroborated organiser with a high prize and open registration is Featured",
    strong.labels.includes("featured") && strong.score >= FEATURED_THRESHOLD,
    `score=${strong.score} labels=${strong.labels.join(",")}`,
  );
  check(
    "it carries the High Prize Pool label",
    strong.labels.includes("high-prize-pool"),
  );
  check(
    "it carries the Recognized Organizer label",
    strong.labels.includes("recognized-organizer"),
  );
  check(
    "and every label is justified by a recorded reason",
    strong.reasons.some((r) => r.factor === "high-prize-pool") &&
      strong.reasons.some((r) => r.factor === "recognized-organizer"),
  );
  check(
    "the prize reason quotes what the listing actually said",
    strong.reasons.find((r) => r.factor === "high-prize-pool")?.evidence.includes("₹5,00,000") ===
      true,
    strong.reasons.find((r) => r.factor === "high-prize-pool")?.evidence,
  );

  const noPrize = scoreHackathon(
    hackathon({ descriptionText: "A weekend of building, with mentors.".padEnd(300, "x") }),
    NOW,
  );
  check(
    "a hackathon stating no prize earns no prize points",
    !noPrize.reasons.some((r) => r.factor.includes("prize")),
  );
  check(
    "and is not labelled High Prize Pool",
    !noPrize.labels.includes("high-prize-pool"),
  );
  check(
    "but is not penalised into exclusion either",
    noPrize.excluded === null && noPrize.score > 0,
    `score=${noPrize.score}`,
  );

  const small = scoreHackathon(
    hackathon({ descriptionText: "Prize pool of ₹20,000 total.".padEnd(300, "x") }),
    NOW,
  );
  check(
    "a small stated prize scores, but below a high one",
    small.score < strong.score && small.reasons.some((r) => r.factor === "stated-prize"),
    `small=${small.score} strong=${strong.score}`,
  );
  check(
    "and does not claim High Prize Pool",
    !small.labels.includes("high-prize-pool"),
  );

  const unknown = scoreHackathon(hackathon({ recognition: UNKNOWN_RECOGNITION }), NOW);
  check(
    "an unverified organiser earns no recognition points",
    !unknown.reasons.some((r) => r.factor.includes("organizer")),
  );
  check(
    "and is not labelled Recognized Organizer",
    !unknown.labels.includes("recognized-organizer"),
  );

  const established = scoreHackathon(hackathon({ recognition: ESTABLISHED }), NOW);
  check(
    "an established organiser scores between unverified and corroborated",
    established.score > unknown.score && established.score < strong.score,
    `unknown=${unknown.score} established=${established.score} corroborated=${strong.score}`,
  );
  check(
    "but still does not claim Recognized Organizer",
    !established.labels.includes("recognized-organizer"),
  );

  const closing = scoreHackathon(hackathon({ deadline: daysAhead(3) }), NOW);
  check(
    "a deadline inside a week is labelled Closing Soon",
    closing.labels.includes("closing-soon"),
  );
  check(
    "a deadline far out is not",
    !scoreHackathon(hackathon({ deadline: daysAhead(60) }), NOW).labels.includes("closing-soon"),
  );
  check(
    "a hackathon with no stated deadline earns no registration points rather than assuming it is open",
    !scoreHackathon(hackathon({ deadline: null }), NOW).reasons.some(
      (r) => r.factor === "registration-open",
    ),
  );
}

/* ------------------------------------------------------------------ *
 * 5. Internship strategy
 * ------------------------------------------------------------------ */

function internships() {
  section("Internship and fresher scoring");

  const strong = scoreInternship(input(), NOW);
  check(
    "a recent internship from a corroborated employer with stated pay is Featured",
    strong.labels.includes("featured") && strong.labels.includes("top-internship"),
    `score=${strong.score} labels=${strong.labels.join(",")}`,
  );
  check(
    "it is labelled Recently Added",
    strong.labels.includes("recently-added"),
  );
  check(
    "stated compensation earns the Stated Stipend label",
    strong.labels.includes("stated-stipend"),
  );

  const undisclosed = scoreInternship(
    input({ compensationKind: "undisclosed", compensationRaw: null }),
    NOW,
  );
  check(
    "undisclosed compensation earns no compensation points",
    !undisclosed.reasons.some((r) => r.factor === "stated-compensation"),
  );
  check(
    "and no Stated Stipend label",
    !undisclosed.labels.includes("stated-stipend"),
  );

  const unpaid = scoreInternship(
    input({ compensationKind: "unpaid", compensationRaw: "Unpaid" }),
    NOW,
  );
  check(
    "'unpaid' is a real answer but is not a stated stipend",
    !unpaid.labels.includes("stated-stipend"),
  );

  /*
   * The rule that a high salary is not quality. Two listings identical but
   * for the size of the figure must score the same.
   */
  const modest = scoreInternship(input({ compensationRaw: "INR 10,000 per month" }), NOW);
  const lavish = scoreInternship(input({ compensationRaw: "INR 5,00,000 per month" }), NOW);
  check(
    "a larger stated figure does NOT score higher — stating it is what counts",
    modest.score === lavish.score,
    `modest=${modest.score} lavish=${lavish.score}`,
  );

  const old = scoreInternship(input({ postedAt: daysAgo(40), createdAt: daysAgo(40) }), NOW);
  check(
    "an older listing scores lower on freshness",
    old.score < strong.score,
    `old=${old.score} fresh=${strong.score}`,
  );
  check(
    "and is not labelled Recently Added",
    !old.labels.includes("recently-added"),
  );
  check(
    `a listing added ${RECENT_DAYS} days ago is still Recently Added`,
    scoreInternship(
      input({ postedAt: null, createdAt: daysAgo(RECENT_DAYS) }),
      NOW,
    ).labels.includes("recently-added"),
  );

  const noCountry = scoreInternship(input({ country: null, mode: "ONSITE" }), NOW);
  check(
    "an unresolved location earns no location points",
    !noCountry.reasons.some((r) => r.factor === "location-clarity"),
  );

  const remote = scoreInternship(input({ country: null, mode: "REMOTE" }), NOW);
  const remoteReason = remote.reasons.find((r) => r.factor === "location-clarity");
  check(
    "remote with no resolved country earns partial credit",
    remoteReason !== undefined,
  );
  check(
    "and the reason says eligibility is unknown rather than implying India",
    remoteReason?.evidence.includes("eligibility is unknown") === true,
    remoteReason?.evidence,
  );

  const vague = scoreInternship(input({ gradBatches: [], degrees: [], skills: [] }), NOW);
  check(
    "a listing stating no eligibility earns no eligibility points",
    !vague.reasons.some((r) => r.factor === "eligibility-clarity"),
  );
  check(
    "an unchecked link earns no link points, but is not excluded",
    !scoreInternship(input({ linkStatus: "PENDING" }), NOW).reasons.some(
      (r) => r.factor === "valid-link",
    ) && scoreInternship(input({ linkStatus: "PENDING" }), NOW).excluded === null,
  );
}

/* ------------------------------------------------------------------ *
 * 6. Strategy routing and score bounds
 * ------------------------------------------------------------------ */

function routing() {
  section("Strategy routing and bounds");

  check("hackathons route to the hackathon strategy", strategyFor("HACKATHON") === "hackathon");
  check("buildathons too", strategyFor("BUILDATHON") === "hackathon");
  check("competitions too", strategyFor("COMPETITION") === "hackathon");
  check("internships route to the internship strategy", strategyFor("INTERNSHIP") === "internship");
  check("full-time roles too", strategyFor("FULL_TIME") === "internship");
  check(
    "a type with no strategy is not scored at all",
    strategyFor("SCHOLARSHIP") === null && scoreListing(input({ type: "SCHOLARSHIP" }), NOW) === null,
  );

  const best = scoreHackathon(hackathon(), NOW);
  check("a score never exceeds 100", best.score <= 100, String(best.score));
  check("a score is never negative", best.score >= 0);
  check(
    "labels contain no duplicates",
    new Set(best.labels).size === best.labels.length,
    best.labels.join(","),
  );
  check(
    "every reason carries a factor, points and evidence",
    best.reasons.every((r) => r.factor && typeof r.points === "number" && r.evidence.length > 0),
  );
  check(
    "the reasons sum to the score, so the total is explainable",
    Math.min(100, best.reasons.reduce((s, r) => s + r.points, 0)) === best.score,
    `reasons=${best.reasons.reduce((s, r) => s + r.points, 0)} score=${best.score}`,
  );
}

/* ------------------------------------------------------------------ *
 * 7. Trending
 * ------------------------------------------------------------------ */

function trending() {
  section("Trending is a rate, not a lifetime total");

  const base = { recentViews: 0, recentNetVotes: 0, recentApplications: 0, ageHours: 24 };

  check(
    "a listing nobody engaged with never trends",
    trendingScore({ ...base }) === 0,
  );
  check(
    "a listing with views trends",
    trendingScore({ ...base, recentViews: 50 }) > 0,
  );

  /* The headline rule: recency beats a large historical count. */
  const oldPopular = trendingScore({
    recentViews: 60,
    recentNetVotes: 0,
    recentApplications: 0,
    ageHours: 24 * 14,
  });
  const newModest = trendingScore({
    recentViews: 25,
    recentNetVotes: 0,
    recentApplications: 0,
    ageHours: 6,
  });
  check(
    "a fresh listing with fewer views out-trends an old one with more",
    newModest > oldPopular,
    `new=${newModest.toFixed(4)} old=${oldPopular.toFixed(4)}`,
  );

  check(
    "a confirmed application counts for more than a view",
    trendingScore({ ...base, recentApplications: 1 }) >
      trendingScore({ ...base, recentViews: 1 }),
  );
  check(
    "a vote counts for more than a view but less than an application",
    trendingScore({ ...base, recentNetVotes: 1 }) > trendingScore({ ...base, recentViews: 1 }) &&
      trendingScore({ ...base, recentNetVotes: 1 }) <
        trendingScore({ ...base, recentApplications: 1 }),
  );

  /* Anti-brigading. */
  const hundredVotes = trendingScore({ ...base, recentNetVotes: 100 });
  const thousandVotes = trendingScore({ ...base, recentNetVotes: 1000 });
  check(
    "votes are capped, so ten times the votes does not mean ten times the score",
    hundredVotes === thousandVotes,
    `100=${hundredVotes.toFixed(4)} 1000=${thousandVotes.toFixed(4)}`,
  );
  check(
    "the cap is the configured maximum contribution",
    thousandVotes ===
      TRENDING_CONFIG.maxVoteContribution / Math.pow(24 + TRENDING_CONFIG.ageOffsetHours, TRENDING_CONFIG.gravity),
  );
  check(
    "a brigade of votes cannot out-trend genuine readership",
    trendingScore({ ...base, recentViews: 500 }) > thousandVotes,
  );

  check(
    "net-negative votes do not push a score below its view-driven value",
    trendingScore({ ...base, recentViews: 10, recentNetVotes: -50 }) ===
      trendingScore({ ...base, recentViews: 10, recentNetVotes: 0 }),
  );
  check(
    "downvotes alone never produce a trending listing",
    trendingScore({ ...base, recentNetVotes: -20 }) === 0,
  );
  check(
    "the quality score is not an input — trending takes no score argument",
    trendingScore.length <= 2,
  );
}

/* ------------------------------------------------------------------ *
 * 8. Presentation and windows
 * ------------------------------------------------------------------ */

function presentation() {
  section("Counts are formatted without inventing a floor");

  check("zero stays zero", formatCount(0) === "0", formatCount(0));
  check("a negative count is shown as zero, never fabricated", formatCount(-5) === "0");
  check("42 views", formatCount(42) === "42");
  check("850 views", formatCount(850) === "850");
  check("1.2K", formatCount(1234) === "1.2K", formatCount(1234));
  check("9.9K", formatCount(9999) === "9.9K", formatCount(9999));
  check("13K", formatCount(13_500) === "13K", formatCount(13_500));
  check("1.4M", formatCount(1_450_000) === "1.4M", formatCount(1_450_000));
  check("counts round down, so a number is never overstated", formatCount(1999) === "1.9K");

  section("The view deduplication window is one UTC day");

  check(
    "the day key is a UTC date",
    dayKey(new Date("2026-12-18T23:59:59Z")) === "2026-12-18",
    dayKey(new Date("2026-12-18T23:59:59Z")),
  );
  check(
    "two instants on the same UTC day share a key",
    dayKey(new Date("2026-12-18T00:00:01Z")) === dayKey(new Date("2026-12-18T23:59:58Z")),
  );
  check(
    "crossing UTC midnight starts a new window",
    dayKey(new Date("2026-12-18T23:59:59Z")) !== dayKey(new Date("2026-12-19T00:00:01Z")),
  );
}

/* ------------------------------------------------------------------ *
 * 9. Cross-section duplication
 * ------------------------------------------------------------------ */

function deduplication() {
  section("A listing earns labels from one strategy only");

  /*
   * The section builder deduplicates by id against a shared `taken` set, so
   * the property to assert here is the one that makes that possible: a
   * listing has exactly one strategy, so it can only ever be a candidate
   * for one of the two featured shelves.
   */
  const all = ["HACKATHON", "BUILDATHON", "COMPETITION", "INTERNSHIP", "FULL_TIME", "PART_TIME"];
  const strategies = all.map((t) => strategyFor(t));
  check(
    "every scoreable type maps to exactly one strategy",
    strategies.every((s) => s === "hackathon" || s === "internship"),
  );
  check(
    "a hackathon can never be a top-internship candidate",
    !scoreHackathon(hackathon(), NOW).labels.includes("top-internship"),
  );
  check(
    "an internship can never claim a prize pool label",
    !scoreInternship(input(), NOW).labels.includes("high-prize-pool"),
  );

  /*
   * Regression: "Top internship" used to be keyed off the *strategy*, and
   * the internship strategy also scores FULL_TIME and PART_TIME. Against
   * the live catalogue that put "Top internship" on a full-time Account
   * Executive posting — a label the listing does not support. The label is
   * now keyed off the listing's own type.
   */
  const asFullTime = scoreInternship(input({ type: "FULL_TIME" }), NOW);
  check(
    "a high-scoring full-time role is not labelled a top internship",
    asFullTime.score >= FEATURED_THRESHOLD && !asFullTime.labels.includes("top-internship"),
    `score ${asFullTime.score}, labels ${asFullTime.labels.join(",") || "(none)"}`,
  );

  const asPartTime = scoreInternship(input({ type: "PART_TIME" }), NOW);
  check(
    "a high-scoring part-time role is not labelled a top internship",
    asPartTime.score >= FEATURED_THRESHOLD && !asPartTime.labels.includes("top-internship"),
  );

  const asIntern = scoreInternship(input({ type: "INTERNSHIP" }), NOW);
  check(
    "a high-scoring internship still earns the top-internship label",
    asIntern.labels.includes("top-internship"),
  );

  check(
    "a low-scoring internship does not earn it",
    !scoreInternship(
      input({ type: "INTERNSHIP", recognition: UNKNOWN_RECOGNITION, compensationKind: null, compensationRaw: null, country: null, mode: "ONSITE", linkStatus: "UNKNOWN", postedAt: daysAgo(200), createdAt: daysAgo(200) }),
      NOW,
    ).labels.includes("top-internship"),
  );
}

/* ------------------------------------------------------------------ *
 * 10. Evidence strings are deterministic
 * ------------------------------------------------------------------ */

function evidenceText() {
  section("Evidence reads the same on every machine");

  /*
   * `toLocaleString()` with no argument reads the host locale. On this
   * machine it rendered a $120,000 prize as "1,20,000" — lakh grouping on a
   * dollar figure, and a different string on a different server. The locale
   * is now chosen from the currency.
   */
  const usd = scoreHackathon(
    hackathon({
      descriptionText: "Hack with us. Prize pool of $120,000 in total. ".padEnd(300, "x"),
    }),
    NOW,
  );
  const usdReason = usd.reasons.find((r) => r.factor === "high-prize-pool");
  check(
    "a dollar prize is grouped in thousands, not lakhs",
    usdReason !== undefined && usdReason.evidence.includes("120,000 USD"),
    usdReason?.evidence ?? "no high-prize-pool reason",
  );

  const inr = scoreHackathon(hackathon(), NOW);
  const inrReason = inr.reasons.find((r) => r.factor === "high-prize-pool");
  check(
    "a rupee prize keeps Indian grouping",
    inrReason !== undefined && inrReason.evidence.includes("5,00,000 INR"),
    inrReason?.evidence ?? "no high-prize-pool reason",
  );

  check(
    "every reason carries its own evidence sentence",
    usd.reasons.every((r) => r.evidence.trim().length > 0),
  );
}

async function main() {
  console.log("\nHighlight ranking verification\n" + "=".repeat(60));

  prizes();
  recognition();
  exclusions();
  hackathons();
  internships();
  routing();
  trending();
  presentation();
  deduplication();
  evidenceText();

  console.log(
    `\n${passed} passed, ${failed} failed`,
  );
  if (failed > 0) process.exitCode = 1;
}

void main();
