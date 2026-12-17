import { resolveCountry } from "@/server/ingestion/country";

/**
 * How an opportunity relates to India.
 *
 * ## Why five buckets and not a boolean
 *
 * "Is this an India job?" collapses four genuinely different situations
 * into one, and every collapse costs something real:
 *
 *   - A role in Bengaluru is an India job.
 *   - A remote role that says "open to candidates in India" is an India
 *     job for a different reason, and only because it said so.
 *   - A global role whose text verifies Indian eligibility — a fellowship
 *     listing India among eligible nationalities — is reachable, but it
 *     is not an India-located job and should not be counted as one.
 *   - A global role that says nothing about India is not an India job,
 *     and deleting it would throw away a genuine opportunity.
 *   - A listing whose location we could not read is *unknown*, which is
 *     a fact about our reading, not about the job.
 *
 * ## The rule that holds all of it together
 *
 * Unknown never becomes India. Not by the employer being Indian, not by
 * the role being remote, not by an Indian city appearing somewhere in a
 * description. A remote job is open to India when it says so, and
 * silence is silence — most remote roles are restricted to a country or
 * a timezone band that is never stated in the listing, so reading
 * "remote" as "open to India" invents an eligibility nobody granted and
 * sends people to apply for jobs they cannot hold.
 */
export type IndiaRelevance =
  /** Located in India. */
  | "india"
  /** Remote, and explicitly stated to be open to India. */
  | "remote-india"
  /** Based elsewhere, but Indian eligibility is verified in the text. */
  | "global-india-eligible"
  /** Based elsewhere, with no verified India eligibility. */
  | "global"
  /** Not enough was stated to place it. */
  | "unknown";

export interface RelevanceVerdict {
  relevance: IndiaRelevance;
  /** The words or field the decision rests on. Never a rationalisation. */
  evidence: string;
}

export interface RelevanceInput {
  location?: string | null;
  country?: string | null;
  city?: string | null;
  workMode?: string | null;
  title?: string | null;
  description?: string | null;
}

/**
 * India named as a place of work or eligibility.
 *
 * Only forms where India is the subject. "India's largest fintech" and
 * "serving customers across India" describe a company and a market, not a
 * hiring location, and both appear constantly in the boilerplate at the
 * top of a job description.
 */
const INDIA_ELIGIBILITY = new RegExp(
  [
    // "open to candidates in India", "hiring in India", "based in India"
    String.raw`\b(?:open|available|eligible|hiring|recruit\w*|based|located|resident\w*|work(?:ing)?|candidates?|applicants?)\b[\s\w,'-]{0,40}\bin\s+india\b`,
    // "anywhere in India", "remote (India)", "India remote"
    String.raw`\banywhere\s+in\s+india\b`,
    String.raw`\bremote\s*[-–(,]\s*india\b`,
    String.raw`\bindia\s*[-–)/,]?\s*remote\b`,
    // "India-based", "India based"
    String.raw`\bindia[\s-]based\b`,
    // Eligibility lists: "open to India, Singapore and the UK"
    String.raw`\b(?:open\s+to|eligible\s+(?:in|countries?|nationalit\w+)|applicants?\s+from|candidates?\s+from)\b[\s\w,'-]{0,60}\bindia\b`,
    // Work authorisation stated for India
    String.raw`\b(?:authoriz\w+|authoris\w+|right\s+to\s+work|work\s+permit)\b[\s\w,'-]{0,30}\bindia\b`,
    // Indian time zone as a stated requirement
    String.raw`\b(?:ist|indian\s+standard\s+time)\b\s*(?:time\s*zone|timezone|hours|overlap)?`,
  ].join("|"),
  "i",
);

/** Phrases about the business, which say nothing about where the job is. */
const ABOUT_THE_COMPANY = new RegExp(
  [
    String.raw`\bindia(?:'s|s)?\s+(?:largest|leading|biggest|fastest|top|first|most)\b`,
    String.raw`\b(?:across|throughout|all\s+over|serving|customers?\s+in|users?\s+in|markets?\s+in)\s+india\b`,
    String.raw`\bmade\s+in\s+india\b`,
    String.raw`\b(?:government|startup\s+ecosystem|economy|market)\s+of\s+india\b`,
  ].join("|"),
  "i",
);

const REMOTE = /\b(remote|work\s+from\s+home|wfh|distributed|anywhere)\b/i;

/**
 * Place one opportunity, using only what it states.
 *
 * The order is not arbitrary. A resolved country is the strongest signal
 * and settles the matter; everything after it is reading the text, which
 * is weaker and is therefore only allowed to produce the weaker buckets.
 */
export function classifyIndiaRelevance(
  input: RelevanceInput,
): RelevanceVerdict {
  const country = resolveCountry(input.location, input.country);
  const locationText = [input.location, input.city].filter(Boolean).join(", ");

  /* 1. A stated country settles where the job is. */
  if (country === "India") {
    return {
      relevance: "india",
      evidence: `country resolves to India from ${input.country ? `the country field "${input.country}"` : `the location "${locationText}"`}`,
    };
  }

  const remote =
    /remote/i.test(input.workMode ?? "") ||
    REMOTE.test(locationText) ||
    REMOTE.test(input.title ?? "");

  /*
   * 2. India named as a place of work or eligibility.
   *
   * Searched in the location and title first, then the description —
   * and company boilerplate is removed before the description is read,
   * because "India's largest fintech" is about the employer, not the
   * vacancy.
   */
  const stated = indiaStatedIn(locationText, input.title, input.description);

  if (country && country !== "India") {
    // Located elsewhere. It may still be open to Indian applicants, but
    // it is not an India job and is never counted as one.
    if (stated) {
      return {
        relevance: "global-india-eligible",
        evidence: `located in ${country}; India eligibility stated: "${stated}"`,
      };
    }
    return {
      relevance: "global",
      evidence: `located in ${country}, with nothing said about Indian eligibility`,
    };
  }

  /* 3. Remote, with no country resolved. */
  if (remote) {
    if (stated) {
      return {
        relevance: "remote-india",
        evidence: `remote, and open to India in its own words: "${stated}"`,
      };
    }
    return {
      /*
       * Remote and silent about India. Not unknown — we know it is
       * remote and we know it never said India — and emphatically not
       * India, which is the inference this whole module exists to
       * refuse.
       */
      relevance: "global",
      evidence:
        "remote, but nothing in the listing says it is open to candidates in India",
    };
  }

  /* 4. Nothing resolved. */
  if (stated) {
    /*
     * No country, not remote, but India is named as the place of work.
     * "Bengaluru" would have resolved a country; this is the case where
     * the listing says "in India" without naming a city.
     */
    return {
      relevance: "india",
      evidence: `no country field, but the listing states the work is in India: "${stated}"`,
    };
  }

  return {
    relevance: "unknown",
    evidence: locationText
      ? `the location "${locationText}" could not be resolved to a country, and India is not named`
      : "no location, country or remote status was stated",
  };
}

/** The matched phrase, or null. Company boilerplate is stripped first. */
function indiaStatedIn(
  locationText: string,
  title?: string | null,
  description?: string | null,
): string | null {
  // A location field naming India is the employer stating it outright.
  if (/\bindia\b/i.test(locationText)) return locationText.trim();

  for (const text of [title ?? "", description ?? ""]) {
    if (!text) continue;
    const cleaned = text.replace(ABOUT_THE_COMPANY, " ");
    const match = INDIA_ELIGIBILITY.exec(cleaned);
    if (match) return match[0].replace(/\s+/g, " ").trim().slice(0, 120);
  }
  return null;
}

/** Tally a batch, for a pilot or an admin report. */
export function tallyRelevance(
  verdicts: readonly RelevanceVerdict[],
): Record<IndiaRelevance, number> {
  const out: Record<IndiaRelevance, number> = {
    india: 0,
    "remote-india": 0,
    "global-india-eligible": 0,
    global: 0,
    unknown: 0,
  };
  for (const v of verdicts) out[v.relevance]++;
  return out;
}
