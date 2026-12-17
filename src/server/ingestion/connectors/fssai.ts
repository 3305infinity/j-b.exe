import { SOURCE_META } from "@/lib/sources/catalog";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * FSSAI Internship Scheme — Food Safety and Standards Authority of India.
 *
 * GET https://sites.fssai.gov.in/internship/api/metadata
 *
 * FSSAI runs a quarterly internship intake under its Internship Scheme
 * 2024. This is an employer publishing its own vacancy, not an aggregator
 * republishing someone else's, so it is the authoritative record.
 *
 * ## Where the facts come from, and why from two places
 *
 * The portal is a single-page app backed by a public JSON endpoint, which
 * is the system of record for the live intake: the quarter, the opening
 * and closing dates, whether applications are open, and which offices and
 * departments are accepting interns this round. Those are read live, so
 * when FSSAI closes the intake this connector sees it immediately.
 *
 * What that endpoint does not carry is the prose of the circular — the
 * tenure, the stipend, the fact that some disciplines are HQ-only. Those
 * come from the signed circular (File No. HR-33012/4/2026-HR-FSSAI, dated
 * 10.12.2026), published at
 * https://sites.fssai.gov.in/internship/documents/advertisement.pdf and
 * read on 2026-12-15.
 *
 * A circular is a scanned document, so it cannot be parsed on each run.
 * Instead the facts taken from it are pinned to `ADVERTISEMENT_VERSION` —
 * the digest the portal itself publishes for the current advertisement.
 * If FSSAI reissues the circular that digest changes, and this connector
 * stops asserting the pinned facts and says so in its warnings rather than
 * publishing last quarter's terms as if they still held. That is the whole
 * point of the pin: stale certainty is worse than acknowledged ignorance.
 *
 * ## One listing per intake
 *
 * The scheme runs quarterly and every quarter uses the same application
 * URL, so `externalId` is the intake itself (`intake-2027-jan`). A re-run
 * updates that listing; a new quarter creates a new one; the old one is
 * closed by the lifecycle pass rather than deleted, which keeps the
 * historical record. The source is marked `selfIdentifying` for the same
 * reason the National Scholarship Portal is — see `SourceMeta`.
 */

const METADATA_URL = "https://sites.fssai.gov.in/internship/api/metadata";

/** Where FSSAI takes applications. Preserved exactly; never synthesised. */
const APPLY_URL = "https://sites.fssai.gov.in/internship/apply";
const PORTAL_URL = "https://sites.fssai.gov.in/internship/";
const ADVERTISEMENT_URL =
  "https://sites.fssai.gov.in/internship/documents/advertisement.pdf";

/** The only board identifier this connector accepts. */
const BOARD = "internship";

/**
 * The advertisement these pinned facts were read from.
 *
 * Published by the portal as `advertisementVersion`. If it stops matching,
 * the circular has been reissued and everything in `CIRCULAR` below is
 * suspect until a human re-reads it.
 */
const ADVERTISEMENT_VERSION =
  "415c66e299dc3e19c99b3f8a88883312bb3badafd5bdc7f34bb6024ed411875d";

/**
 * Facts quoted from the circular dated 10.12.2026. Each one is something
 * the document states outright — nothing here is inferred.
 */
const CIRCULAR = {
  fileNumber: "HR-33012/4/2026-HR-FSSAI",
  dated: "10.12.2026",
  scheme: "Internship Scheme 2024",
  tenure:
    "Minimum 2 months, extendable to a maximum of 6 months. The circular states that no internship of less than 2 months will be offered.",
  /*
   * Rs 10,000 for the WHOLE internship, not per month, and conditional.
   * Both halves matter: a reader who assumes "per month" over a six-month
   * placement is out by a factor of six, and one who assumes it is
   * automatic has missed that it depends on attendance and assessment.
   */
  stipend:
    "A stipend of Rs. 10,000 for the whole internship period, paid to interns assessed as deserving on the recommendation of the office or division they are attached to. The circular bases that on attendance, the reporting officer's assessment and evaluation of the intern's report.",
  workingSpace:
    "Interns must bring their own laptops. FSSAI provides working space and internet but does not cover lodging, travel or boarding.",
  certificate:
    "A certificate is awarded on successful completion, following submission and review of a final report or presentation.",
  noc: "A No Objection Certificate from the applicant's institute is required at joining, with a letter confirming student status and a character certificate.",
  /** Disciplines the circular restricts to headquarters. */
  hqOnly: [
    "Business Administration & Management (including policy regulation, finance, taxation law, marketing, psychology, human resource, economics, statistics, ICT and entrepreneurship)",
    "Post Graduate Degree/Diploma in Public Policy or Public Administration",
    "Bachelor/Master of Law",
    "Degree/Diploma in Library & Information Science",
  ],
  /** Stated verbatim because it is the one applicants most often misread. */
  btechNote:
    "B.E./B.Tech in Computer Science, Information Technology, Software Engineering or a related stream is open to 3rd and 4th year students only — not 1st or 2nd year.",
  allocation:
    "Areas chosen in the application are treated as a preference only and are not a confirmation of allocation to that department.",
  selection:
    "Applications are scrutinised by the nominated Nodal Officers. The circular does not give dates for the shortlist or for joining; both are stated as 'will be communicated'.",
} as const;

interface FssaiPlace {
  id?: string;
  label?: string;
  active?: boolean;
}

interface FssaiDepartment {
  id?: string;
  label?: string;
  active?: boolean;
  placeId?: string;
}

interface FssaiMetadata {
  places?: FssaiPlace[];
  departments?: FssaiDepartment[];
  criteria?: { id?: string; label?: string }[];
  month?: string;
  year?: string;
  openingDate?: string;
  closingDate?: string;
  open?: boolean;
  intakeState?: string;
  intakeMessage?: string;
  advertisementVersion?: string;
  helpEmail?: string;
}

const MONTHS: Record<string, { index: number; name: string; quarterEnd: string }> = {
  jan: { index: 0, name: "January", quarterEnd: "March" },
  apr: { index: 3, name: "April", quarterEnd: "June" },
  jul: { index: 6, name: "July", quarterEnd: "September" },
  oct: { index: 9, name: "October", quarterEnd: "December" },
};

/**
 * `YYYY-MM-DD` as the portal writes it, to an instant.
 *
 * The portal states its own cut-off as "11:59 PM India time", so a closing
 * date is taken as the end of that day in IST (UTC+5:30) rather than
 * midnight UTC — which would close the listing five and a half hours early
 * and, for an applicant in India, on the wrong day.
 */
export function parsePortalDate(
  value: string | undefined,
  endOfDay = false,
): string | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;

  const [, y, mo, d] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  // IST is UTC+5:30: 23:59 IST is 18:29 UTC the same day; 00:00 IST is
  // 18:30 UTC the previous day.
  const at = endOfDay
    ? Date.UTC(year, month - 1, day, 18, 29, 59)
    : Date.UTC(year, month - 1, day, 18, 30, 0) - 86_400_000;

  const check = new Date(endOfDay ? at : at + 86_400_000);
  if (check.getUTCMonth() !== month - 1) return null;

  return new Date(at).toISOString();
}

/** A stable id for one quarterly intake. */
export function intakeId(month: string, year: string): string {
  return `intake-${year}-${month.trim().toLowerCase()}`;
}

/**
 * Builds the listing text from the metadata and the pinned circular.
 *
 * `trusted` is false when the portal's advertisement digest no longer
 * matches the one these facts were read from; everything drawn from the
 * circular is then omitted rather than restated.
 */
export function describeIntake(
  meta: FssaiMetadata,
  trusted: boolean,
): string {
  const lines: string[] = [];

  const month = (meta.month ?? "").toLowerCase();
  const quarter = MONTHS[month];
  const span =
    quarter && meta.year
      ? `${quarter.name}–${quarter.quarterEnd} ${meta.year}`
      : `${meta.month ?? "the next"} ${meta.year ?? ""}`.trim();

  lines.push(
    `Internship at the Food Safety and Standards Authority of India (FSSAI), a statutory authority under the Ministry of Health & Family Welfare, for the ${span} quarter.`,
  );

  if (trusted) {
    lines.push("", `Tenure: ${CIRCULAR.tenure}`);
    lines.push("", `Stipend: ${CIRCULAR.stipend}`);
  }

  /* ---------------------------- where ---------------------------- */

  const places = (meta.places ?? []).filter((p) => p.active && p.label);
  if (places.length) {
    const hq = places.filter((p) => /^HQ\b/i.test(p.label!));
    const labs = places.filter((p) => /^NFL\b/i.test(p.label!));
    const regional = places.filter(
      (p) => !hq.includes(p) && !labs.includes(p),
    );

    lines.push("", "Locations open this intake:");
    /*
     * The three tiers are kept apart because they take different people:
     * the laboratories take technically qualified candidates for sampling
     * and testing, the regional offices work on imports clearance, and
     * several disciplines are headquarters-only.
     */
    if (hq.length) {
      lines.push(`  Headquarters — ${hq.map((p) => p.label).join(", ")}`);
    }
    if (regional.length) {
      lines.push(
        `  Regional offices — ${regional.map((p) => p.label).join(", ")}`,
      );
    }
    if (labs.length) {
      lines.push(
        `  National Food Laboratories — ${labs.map((p) => p.label).join(", ")}`,
      );
    }
  }

  /* -------------------- departments, per place -------------------- */

  const byPlace = new Map<string, string[]>();
  for (const d of meta.departments ?? []) {
    if (!d.active || !d.label || !d.placeId) continue;
    const list = byPlace.get(d.placeId) ?? [];
    list.push(d.label);
    byPlace.set(d.placeId, list);
  }

  if (byPlace.size) {
    lines.push("", "Departments accepting interns, by location:");
    for (const place of places) {
      const departments = byPlace.get(place.id ?? "");
      if (!departments?.length) continue;
      lines.push(`  ${place.label}: ${departments.join(", ")}`);
    }
    /*
     * Spelled out because the opposite reading is the costly one: an
     * applicant who assumes every discipline is taken everywhere can pick
     * a location that has no department for their subject.
     */
    lines.push(
      "",
      "Not every discipline is offered at every location — departments differ by office, and FSSAI asks applicants to check that the place they choose offers their subject.",
    );
  }

  /* ------------------------- eligibility ------------------------- */

  const criteria = (meta.criteria ?? [])
    .map((c) => c.label)
    .filter((l): l is string => Boolean(l) && l !== "Any Other.");

  if (criteria.length) {
    lines.push("", "Eligibility — students currently pursuing a full-time degree in:");
    for (const c of criteria) lines.push(`  • ${c}`);
  }

  if (trusted) {
    lines.push("", CIRCULAR.btechNote);
    lines.push(
      "",
      `Offered at headquarters only: ${CIRCULAR.hqOnly.join("; ")}.`,
    );
    lines.push("", CIRCULAR.allocation);
    lines.push("", CIRCULAR.selection);
    lines.push("", `Working arrangements: ${CIRCULAR.workingSpace}`);
    lines.push("", `At joining: ${CIRCULAR.noc}`);
    lines.push("", CIRCULAR.certificate);
  } else {
    /*
     * The advertisement changed. Say so rather than repeating terms that
     * may no longer hold.
     */
    lines.push(
      "",
      "FSSAI has reissued the advertisement since these details were last verified, so the tenure, stipend and eligibility restrictions are not restated here. Read the official advertisement before applying.",
    );
  }

  /* --------------------------- dates --------------------------- */

  if (meta.openingDate) lines.push("", `Applications opened: ${meta.openingDate}.`);
  if (meta.closingDate) {
    lines.push(`Last date to apply: ${meta.closingDate} (11:59 PM India time).`);
  }

  lines.push("", `Official advertisement: ${ADVERTISEMENT_URL}`);
  if (meta.helpEmail) lines.push(`Queries: ${meta.helpEmail}`);
  if (trusted) {
    lines.push(
      `Circular ${CIRCULAR.fileNumber} dated ${CIRCULAR.dated}, under the FSSAI ${CIRCULAR.scheme}.`,
    );
  }
  lines.push(
    "Source: FSSAI Internship Portal (sites.fssai.gov.in), Government of India.",
  );

  return lines.join("\n");
}

export function toJob(meta: FssaiMetadata): RawJob | null {
  const month = meta.month;
  const year = meta.year;
  if (!month || !year) return null;

  const deadline = parsePortalDate(meta.closingDate, true);
  // No stated closing date, no listing: a government application window
  // is never left open-ended here.
  if (!deadline) return null;

  const trusted = meta.advertisementVersion === ADVERTISEMENT_VERSION;
  const quarter = MONTHS[month.toLowerCase()];
  const span = quarter
    ? `${quarter.name}–${quarter.quarterEnd} ${year}`
    : `${month} ${year}`;

  return {
    externalId: intakeId(month, year),
    externalUrl: PORTAL_URL,
    applicationUrl: APPLY_URL,
    /*
     * Names the quarter, so a later intake is visibly a different
     * opportunity rather than looking like a duplicate of this one.
     */
    title: `FSSAI Internship — ${span} intake`,
    companyName: "Food Safety and Standards Authority of India (FSSAI)",
    country: "India",
    location: "India",
    employmentType: "Internship",
    descriptionText: describeIntake(meta, trusted),
    deadline,
    postedAt: parsePortalDate(meta.openingDate) ?? undefined,
    raw: meta as unknown as Record<string, unknown>,
  };
}

async function fetchMetadata(
  http: HttpClient,
  signal?: AbortSignal,
): Promise<FssaiMetadata> {
  return http.getJson<FssaiMetadata>(METADATA_URL, { signal });
}

export const fssaiConnector: JobConnector = {
  meta: SOURCE_META.fssai,

  validateBoard(boardIdentifier) {
    if (boardIdentifier.trim().toLowerCase() !== BOARD) {
      return {
        ok: false,
        reason: `FSSAI publishes one internship scheme, so the only board is "${BOARD}".`,
      };
    }
    return { ok: true };
  },

  async probeBoard(_boardIdentifier, http) {
    try {
      const meta = await fetchMetadata(http);
      if (!meta || typeof meta !== "object" || !meta.month || !meta.year) {
        return {
          ok: false,
          reason:
            "The metadata endpoint answered but carried no intake, so the portal has probably changed shape.",
        };
      }
      return { ok: true, jobCount: meta.open ? 1 : 0 };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  },

  async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
    const warnings: string[] = [];
    const meta = await fetchMetadata(ctx.http, ctx.signal);

    /*
     * A malformed response is an error. An intake that is merely closed is
     * not — see below. Keeping those apart is the whole lifecycle story
     * for this source.
     */
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
      throw new Error("The FSSAI metadata endpoint returned an unexpected shape.");
    }
    if (!meta.month || !meta.year) {
      throw new Error(
        "The FSSAI metadata endpoint named no intake month or year; the portal has changed.",
      );
    }

    if (meta.advertisementVersion !== ADVERTISEMENT_VERSION) {
      warnings.push(
        "FSSAI has reissued the internship advertisement. Details taken from the circular (tenure, stipend, HQ-only disciplines) are withheld until it is re-read.",
      );
    }

    const open = meta.open === true || meta.intakeState === "open";
    if (!open) {
      /*
       * Deliberately an empty success. The intake really has closed, and
       * reporting that lets the lifecycle pass close the listing — which
       * is the correct outcome, and is not the same as the portal being
       * broken. The listing is closed, never deleted, so the record of
       * this quarter survives.
       */
      warnings.push(
        `The ${meta.month} ${meta.year} intake is not open (state: ${meta.intakeState ?? "unknown"}), so no listing is published.`,
      );
      return { jobs: [], warnings };
    }

    const job = toJob(meta);
    if (!job) {
      throw new Error(
        "The FSSAI intake is open but carried no usable closing date.",
      );
    }

    return { jobs: [job], warnings };
  },
};
