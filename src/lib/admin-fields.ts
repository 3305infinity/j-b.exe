/**
 * Which fields the Add Opportunity form shows, per opportunity type.
 *
 * A hackathon has no stipend and no graduating batch; a scholarship has no
 * work mode and no experience level. Showing every field for every type
 * produced a form where most boxes were wrong to fill in, and a form like
 * that gets filled in anyway — which is how a catalogue ends up claiming a
 * hackathon pays ₹40,000 a month.
 *
 * So the type picks the fields. This is presentation only: the server
 * validates whatever arrives regardless, and a field that is hidden simply
 * is not sent, which the store records as "not stated" rather than as a
 * zero or an empty string.
 *
 * Pure data, no imports — shared by the form and its tests.
 */

export type FieldKey =
  | "roleCategory"
  | "mode"
  | "location"
  | "city"
  | "country"
  | "pay"
  | "prize"
  | "stipend"
  | "deadline"
  | "postedAt"
  | "experienceLevel"
  | "gradBatches"
  | "degrees"
  | "branches"
  | "skills";

/** Shown for every type, so they are not repeated in each list below. */
export const ALWAYS: FieldKey[] = ["location", "city", "country", "deadline"];

const BY_TYPE: Record<string, FieldKey[]> = {
  FULL_TIME: [
    "roleCategory",
    "mode",
    "pay",
    "postedAt",
    "experienceLevel",
    "skills",
    "degrees",
    "branches",
  ],
  PART_TIME: [
    "roleCategory",
    "mode",
    "pay",
    "postedAt",
    "experienceLevel",
    "skills",
  ],
  INTERNSHIP: [
    "roleCategory",
    "mode",
    "stipend",
    "postedAt",
    "gradBatches",
    "degrees",
    "branches",
    "skills",
  ],
  // Competitions pay a prize, not a salary, and nobody has "experience" in
  // one. Skills stay: they are how a student finds a hackathon worth entering.
  HACKATHON: ["mode", "prize", "postedAt", "skills", "gradBatches"],
  BUILDATHON: ["mode", "prize", "postedAt", "skills", "gradBatches"],
  COMPETITION: ["mode", "prize", "postedAt", "skills", "gradBatches"],
  // An award amount is money but not periodic pay, so it uses the free-text
  // amount field rather than min/max/period.
  SCHOLARSHIP: ["prize", "degrees", "branches", "gradBatches"],
  FELLOWSHIP: ["mode", "prize", "postedAt", "degrees", "branches", "skills"],
  RESEARCH: [
    "roleCategory",
    "mode",
    "stipend",
    "postedAt",
    "degrees",
    "branches",
    "skills",
  ],
  PROGRAM: ["mode", "postedAt", "degrees", "gradBatches", "skills"],
};

/** The fields to render for a type, in order, including the shared ones. */
export function fieldsFor(type: string): Set<FieldKey> {
  return new Set<FieldKey>([...ALWAYS, ...(BY_TYPE[type] ?? [])]);
}

/** What to call the money field for this type, when it has one. */
export function moneyLabel(type: string): string {
  if (type === "INTERNSHIP" || type === "RESEARCH") return "Stipend";
  if (type === "SCHOLARSHIP") return "Award amount";
  if (type === "FELLOWSHIP") return "Grant or stipend";
  if (type === "HACKATHON" || type === "BUILDATHON" || type === "COMPETITION")
    return "Prize pool";
  return "Compensation";
}

/**
 * A readable pay line from a range, when the admin did not write one.
 *
 * The public card prints `salaryRaw` and falls back to the literal word
 * "Disclosed" when it is missing — so a listing entered as 25000–40000 INR
 * per month would have appeared as "Disclosed", which tells a reader
 * nothing. Composing it here means the stored row is right, not just the
 * preview.
 *
 * Returns null when there is no range, which the card reads as "not
 * stated" — never as zero.
 */
export function composeSalaryRaw(input: {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: string | null;
}): string | null {
  const { min, max, currency, period } = input;
  if (min === null && max === null) return null;

  const symbol = currency === "INR" ? "₹" : currency ? `${currency} ` : "";
  const money = (n: number) =>
    currency === "INR"
      ? `${symbol}${n.toLocaleString("en-IN")}`
      : `${symbol}${n.toLocaleString("en-US")}`;

  const amount =
    min !== null && max !== null && min !== max
      ? `${money(min)}–${money(max)}`
      : money((min ?? max) as number);

  return period ? `${amount} per ${period}` : amount;
}

/** Human labels for the type select, matching the public taxonomy. */
export const TYPE_LABELS: Record<string, string> = {
  FULL_TIME: "Full-time job",
  PART_TIME: "Part-time job",
  INTERNSHIP: "Internship",
  HACKATHON: "Hackathon",
  BUILDATHON: "Buildathon",
  COMPETITION: "Competition",
  SCHOLARSHIP: "Scholarship",
  FELLOWSHIP: "Fellowship",
  RESEARCH: "Research",
  PROGRAM: "Program",
};
