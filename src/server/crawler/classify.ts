import type { ExtractedOpportunity } from "@/server/crawler/extractors";

/**
 * Deciding what an extracted page actually is.
 *
 * A crawler that fetches career pages will mostly find things that are
 * not opportunities: an "About us", a press release, a privacy policy, a
 * category index. Letting those through is worse than missing listings,
 * because a catalogue full of "Life at Acme" is a catalogue nobody
 * trusts.
 *
 * Classification here is evidence-based and shows its working. Every
 * decision carries the signals that produced it, so a wrong call can be
 * read back and argued with rather than guessed at. Where the evidence is
 * thin the answer is `needsReview` — which routes to the existing
 * intelligence/review flow instead of inventing a confident label.
 */

export type OpportunityCategory =
  | "FULL_TIME"
  | "PART_TIME"
  | "INTERNSHIP"
  | "HACKATHON"
  | "COMPETITION"
  | "SCHOLARSHIP"
  | "FELLOWSHIP"
  | "RESEARCH"
  | "PROGRAM";

export interface Classification {
  category: OpportunityCategory | null;
  confidence: number;
  reasons: string[];
  /** True when this should not be published without a human looking. */
  needsReview: boolean;
  /** Set when the page is not an opportunity at all. */
  rejected?: string;
}

interface Rule {
  category: OpportunityCategory;
  /** Matched against the title: strong evidence. */
  title: RegExp;
  /** Matched against the body: weaker, corroborating evidence. */
  body?: RegExp;
  weight: number;
}

const RULES: Rule[] = [
  {
    category: "INTERNSHIP",
    title: /\b(intern|internship|industrial training|apprentice(ship)?|trainee)\b/i,
    body: /\b(intern|internship|stipend)\b/i,
    weight: 0.9,
  },
  {
    category: "HACKATHON",
    title: /\b(hackathon|hack\s?day|hacks?\b|buildathon|codefest|datathon)\b/i,
    body: /\b(hackathon|teams?|submission deadline|devpost|judging)\b/i,
    weight: 0.9,
  },
  {
    category: "COMPETITION",
    title: /\b(competition|contest|challenge|olympiad|quiz|championship|round\b)\b/i,
    body: /\b(prize|leaderboard|rounds?|participants?)\b/i,
    weight: 0.75,
  },
  {
    category: "SCHOLARSHIP",
    title: /\b(scholarship|scholarships|merit[- ]cum[- ]means|fee waiver|bursary)\b/i,
    body: /\b(scholarship|tuition|income limit|eligib)\b/i,
    weight: 0.9,
  },
  {
    category: "FELLOWSHIP",
    title: /\b(fellowship|fellow|residency programme|residency program)\b/i,
    body: /\b(fellowship|cohort|stipend|mentor)\b/i,
    weight: 0.85,
  },
  {
    category: "RESEARCH",
    title: /\b(research (intern|assistant|associate|scholar|project)|phd|postdoc|post[- ]doctoral|jrf|srf)\b/i,
    body: /\b(research|laboratory|publication|supervisor)\b/i,
    weight: 0.85,
  },
  {
    category: "PROGRAM",
    title: /\b(programme|program|bootcamp|accelerator|incubator|cohort|course)\b/i,
    weight: 0.5,
  },
  {
    category: "PART_TIME",
    title: /\b(part[- ]time|contract|freelance|consultant)\b/i,
    weight: 0.6,
  },
];

/**
 * Pages that are not opportunities, however much they talk about jobs.
 *
 * Checked before the positive rules: "Life at Acme — join our team" would
 * otherwise classify cheerfully as a full-time role.
 */
const NOT_AN_OPPORTUNITY: { pattern: RegExp; why: string }[] = [
  { pattern: /^(about|about us|our story|life at|culture|benefits|perks)\b/i, why: "company marketing page" },
  { pattern: /^(privacy|terms|cookie|legal|disclaimer|accessibility)\b/i, why: "legal or policy page" },
  { pattern: /^(blog|news|press release|announcement|newsletter)\b/i, why: "news or blog article" },
  { pattern: /^(search|results|browse|all jobs|job search|current openings)\b/i, why: "index or search page, not one listing" },
  { pattern: /^(login|sign in|sign up|register|dashboard|404|page not found)\b/i, why: "application chrome" },
  { pattern: /\b(how to apply for jobs|resume tips|interview tips|career advice)\b/i, why: "advice article" },
];

/** Signals that it is a real posting rather than prose about postings. */
const POSTING_SIGNALS: { pattern: RegExp; label: string; weight: number }[] = [
  { pattern: /\b(apply now|apply here|submit your application|application form)\b/i, label: "apply call-to-action", weight: 0.2 },
  { pattern: /\b(eligibility|eligible candidates|who can apply|qualifications?)\b/i, label: "eligibility section", weight: 0.15 },
  { pattern: /\b(last date|deadline|closing date|apply before|applications? close)\b/i, label: "stated deadline", weight: 0.2 },
  { pattern: /\b(responsibilities|requirements|what you.ll do|job description)\b/i, label: "job description structure", weight: 0.15 },
  { pattern: /\b(stipend|salary|ctc|compensation|remuneration)\b/i, label: "compensation mentioned", weight: 0.1 },
];

export function classify(
  candidate: ExtractedOpportunity,
  fallback: OpportunityCategory = "FULL_TIME",
): Classification {
  const title = (candidate.title ?? "").trim();
  const body = `${candidate.description ?? ""} ${candidate.employmentType ?? ""}`;
  const reasons: string[] = [];

  if (!title) {
    return {
      category: null,
      confidence: 0,
      reasons: ["No title."],
      needsReview: false,
      rejected: "no title",
    };
  }

  for (const { pattern, why } of NOT_AN_OPPORTUNITY) {
    if (pattern.test(title)) {
      return {
        category: null,
        confidence: 0,
        reasons: [`Title matches a non-opportunity shape: ${why}.`],
        needsReview: false,
        rejected: why,
      };
    }
  }

  /* --------------------- is it a posting at all? --------------------- */

  let postingEvidence = 0;
  for (const s of POSTING_SIGNALS) {
    if (s.pattern.test(body) || s.pattern.test(title)) {
      postingEvidence += s.weight;
      reasons.push(`Signal: ${s.label}.`);
    }
  }

  /* ----------------------- which category? ----------------------- */

  let best: { rule: Rule; score: number } | null = null;
  for (const rule of RULES) {
    let score = 0;
    if (rule.title.test(title)) {
      score += rule.weight;
      reasons.push(`Title matches ${rule.category}.`);
    } else if (rule.body?.test(body)) {
      // Body-only evidence is weaker: a job ad may merely mention interns.
      score += rule.weight * 0.35;
      reasons.push(`Body mentions ${rule.category}.`);
    }
    if (score > (best?.score ?? 0)) best = { rule, score };
  }

  const categoryScore = best?.score ?? 0.3;

  if (!best) {
    reasons.push(`No category rule matched; defaulting to ${fallback}.`);
  }

  /*
   * The extractor's own confidence is folded in, because the same title
   * means different things depending on where it came from: a JSON-LD
   * JobPosting is the publisher asserting "this is a job", while an
   * `<h1>` is us guessing from presentation markup.
   */
  const confidence = Math.min(
    1,
    candidate.confidence * (0.5 + categoryScore / 2) + postingEvidence,
  );

  /*
   * Below this, the page may well be an opportunity but the evidence
   * will not carry it. Sent to review rather than published or binned —
   * the catalogue's credibility is the thing being protected.
   */
  const needsReview = confidence < 0.55;
  if (needsReview) {
    reasons.push(
      `Confidence ${confidence.toFixed(2)} is below the publication threshold; queued for review.`,
    );
  }

  return {
    category: best?.rule.category ?? (postingEvidence > 0 ? fallback : null),
    confidence: Number(confidence.toFixed(3)),
    reasons,
    needsReview,
    rejected:
      !best && postingEvidence === 0
        ? "no opportunity signals of any kind"
        : undefined,
  };
}
