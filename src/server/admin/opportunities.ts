import "server-only";

import type { Prisma } from "@prisma/client";

import { getPrisma } from "@/server/db";
import { composeSalaryRaw } from "@/lib/admin-fields";
import { companyMark, htmlToText, slugify } from "@/server/ingestion/text";

/**
 * Administrator-authored opportunities.
 *
 * Everything an admin can write to the catalogue goes through here, so the
 * rules live in one place rather than in two route handlers that drift.
 *
 * ## The two invariants
 *
 * 1. **An admin row is marked as one.** `adminManaged: true` is set on
 *    create and never cleared. The ingestion store reads it to decide not
 *    to rewrite or close the row — see `prisma-store.upsertJob`.
 *
 * 2. **`adminManaged` is private.** It never appears in a public response.
 *    A reader should not be able to tell which listings we typed and which
 *    a board gave us, because the distinction is ours, not theirs. The
 *    public catalogue selects explicit columns and does not include it,
 *    and nothing here is reachable without `requireAdmin`.
 *
 * Validation is hand-written rather than schema-library-driven to match the
 * rest of the server, and it is strict in one direction only: it rejects
 * what would corrupt a row, and leaves optional fields absent rather than
 * inventing values. An empty stipend box means "not stated", never zero —
 * the same rule the Explore filters already depend on.
 */

export const OPPORTUNITY_TYPES = [
  "INTERNSHIP",
  "FULL_TIME",
  "PART_TIME",
  "HACKATHON",
  "BUILDATHON",
  "COMPETITION",
  "SCHOLARSHIP",
  "FELLOWSHIP",
  "RESEARCH",
  "PROGRAM",
] as const;

export const ROLE_CATEGORIES = [
  "ENGINEERING",
  "DATA",
  "DESIGN",
  "PRODUCT",
  "RESEARCH",
  "BUSINESS",
  "OTHER",
] as const;

export const WORK_MODES = ["REMOTE", "HYBRID", "ONSITE", "UNKNOWN"] as const;

export const EXPERIENCE_LEVELS = ["NONE", "ENTRY", "MID", "UNKNOWN"] as const;

export const PUBLICATION_STATES = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;

export type OpportunityTypeValue = (typeof OPPORTUNITY_TYPES)[number];
export type PublicationStateValue = (typeof PUBLICATION_STATES)[number];

/** A field-level complaint the form can show next to the input. */
export interface FieldError {
  field: string;
  message: string;
}

export interface AdminOpportunityInput {
  title: string;
  companyName: string;
  companyLogoUrl?: string | null;
  companyWebsite?: string | null;
  type: OpportunityTypeValue;
  roleCategory?: string | null;
  location?: string | null;
  city?: string | null;
  country?: string | null;
  mode?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  salaryPeriod?: string | null;
  salaryRaw?: string | null;
  skills?: string[];
  deadline?: string | null;
  postedAt?: string | null;
  experienceLevel?: string | null;
  gradBatches?: number[];
  degrees?: string[];
  branches?: string[];
  descriptionText?: string | null;
  descriptionHtml?: string | null;
  applicationUrl: string;
  publication?: PublicationStateValue;
}

/* ------------------------------ validation ------------------------------ */

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null {
  const candidate = text(value);
  return candidate && (allowed as readonly string[]).includes(candidate)
    ? (candidate as T)
    : null;
}

function wholeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? Math.round(n) : null;
}

function stringList(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const cleaned = text(entry);
    // Case-insensitive de-duplication: "React" and "react" are one skill,
    // and a chip list that shows both looks like a bug to the reader.
    if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
    seen.add(cleaned.toLowerCase());
    out.push(cleaned);
  }
  return out;
}

/**
 * Only `http` and `https`, and only an absolute URL.
 *
 * `javascript:` is the one that matters: the apply control renders this
 * straight into an `href`, so a stored `javascript:` URL would execute in
 * a reader's browser on click. A relative path is rejected too — it would
 * resolve against our own origin and send the reader nowhere useful.
 */
function httpUrl(value: unknown): string | null {
  const candidate = text(value);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** A date the browser sent as `YYYY-MM-DD` or a full ISO string. */
function date(value: unknown): Date | null {
  const candidate = text(value);
  if (!candidate) return null;
  const parsed = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(candidate) ? `${candidate}T00:00:00Z` : candidate,
  );
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Turn a request body into either a validated input or a list of
 * complaints. The caller returns the complaints as a 422 and the form
 * paints each one next to its field.
 */
export function parseInput(
  body: unknown,
): { ok: true; value: AdminOpportunityInput } | { ok: false; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const raw = (body ?? {}) as Record<string, unknown>;

  const title = text(raw.title);
  if (!title) errors.push({ field: "title", message: "A title is required." });
  else if (title.length > 300)
    errors.push({ field: "title", message: "Keep the title under 300 characters." });

  const companyName = text(raw.companyName);
  if (!companyName)
    errors.push({
      field: "companyName",
      message: "Name the company, college or organiser.",
    });

  const type = oneOf(raw.type, OPPORTUNITY_TYPES);
  if (!type)
    errors.push({ field: "type", message: "Choose what kind of opportunity this is." });

  const applicationUrl = httpUrl(raw.applicationUrl);
  if (!applicationUrl)
    errors.push({
      field: "applicationUrl",
      message: "An apply link starting with http:// or https:// is required.",
    });

  const salaryMin = wholeNumber(raw.salaryMin);
  const salaryMax = wholeNumber(raw.salaryMax);
  if (salaryMin !== null && salaryMin < 0)
    errors.push({ field: "salaryMin", message: "Cannot be negative." });
  if (salaryMax !== null && salaryMax < 0)
    errors.push({ field: "salaryMax", message: "Cannot be negative." });
  if (salaryMin !== null && salaryMax !== null && salaryMin > salaryMax)
    errors.push({
      field: "salaryMax",
      message: "The maximum is below the minimum.",
    });

  const logo = raw.companyLogoUrl === undefined ? null : httpUrl(raw.companyLogoUrl);
  if (raw.companyLogoUrl !== undefined && text(raw.companyLogoUrl) && !logo)
    errors.push({
      field: "companyLogoUrl",
      message: "A logo must be an http:// or https:// image URL.",
    });

  const website = raw.companyWebsite === undefined ? null : httpUrl(raw.companyWebsite);
  if (raw.companyWebsite !== undefined && text(raw.companyWebsite) && !website)
    errors.push({
      field: "companyWebsite",
      message: "A website must start with http:// or https://.",
    });

  const descriptionHtml = text(raw.descriptionHtml);

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      title: title!,
      companyName: companyName!,
      companyLogoUrl: logo,
      companyWebsite: website,
      type: type!,
      roleCategory: oneOf(raw.roleCategory, ROLE_CATEGORIES) ?? "OTHER",
      location: text(raw.location),
      city: text(raw.city),
      country: text(raw.country),
      mode: oneOf(raw.mode, WORK_MODES) ?? "UNKNOWN",
      salaryMin,
      salaryMax,
      salaryCurrency: text(raw.salaryCurrency),
      salaryPeriod: text(raw.salaryPeriod),
      salaryRaw: text(raw.salaryRaw),
      skills: stringList(raw.skills),
      deadline: date(raw.deadline)?.toISOString() ?? null,
      postedAt: date(raw.postedAt)?.toISOString() ?? null,
      experienceLevel: oneOf(raw.experienceLevel, EXPERIENCE_LEVELS) ?? "UNKNOWN",
      gradBatches: Array.isArray(raw.gradBatches)
        ? raw.gradBatches
            .map(wholeNumber)
            .filter((n): n is number => n !== null && n >= 1900 && n <= 2100)
        : stringList(raw.gradBatches)
            .map(wholeNumber)
            .filter((n): n is number => n !== null && n >= 1900 && n <= 2100),
      degrees: stringList(raw.degrees),
      branches: stringList(raw.branches),
      descriptionText:
        text(raw.descriptionText) ??
        // A description typed as HTML still needs its text form: the search
        // vector and every card excerpt read `descriptionText`, so storing
        // only HTML would make the listing unfindable.
        (descriptionHtml ? htmlToText(descriptionHtml) : null),
      descriptionHtml,
      applicationUrl: applicationUrl!,
      publication: oneOf(raw.publication, PUBLICATION_STATES) ?? "DRAFT",
    },
  };
}

/* -------------------------------- writes -------------------------------- */

/** Find or create the company, and fill in details the admin supplied. */
async function ensureCompany(input: AdminOpportunityInput): Promise<string> {
  const db = getPrisma();
  const slug = slugify(input.companyName) || "company";

  const existing = await db.company.findUnique({
    where: { slug },
    select: { id: true, logoUrl: true, website: true },
  });

  if (existing) {
    /*
     * Only fill gaps. An admin adding a second listing for a company we
     * already know should not blank its logo by leaving the box empty,
     * and should not silently overwrite one a previous admin set.
     */
    const fill: Prisma.CompanyUpdateInput = {};
    if (input.companyLogoUrl && !existing.logoUrl) fill.logoUrl = input.companyLogoUrl;
    if (input.companyWebsite && !existing.website) fill.website = input.companyWebsite;
    if (Object.keys(fill).length > 0) {
      await db.company.update({ where: { id: existing.id }, data: fill });
    }
    return existing.id;
  }

  const created = await db.company.create({
    data: {
      slug,
      name: input.companyName,
      logoUrl: input.companyLogoUrl ?? null,
      website: input.companyWebsite ?? null,
      // The two-letter fallback every card already renders when there is
      // no logo, so an admin who skips the logo field still gets a mark.
      mark: companyMark(input.companyName),
    },
    select: { id: true },
  });
  return created.id;
}

/** A slug no existing row holds. Collisions get a short numeric suffix. */
async function uniqueSlug(base: string, ignoreId?: string): Promise<string> {
  const db = getPrisma();
  const root = slugify(base) || "opportunity";
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = attempt === 0 ? root : `${root}-${attempt + 1}`;
    const clash = await db.opportunity.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!clash || clash.id === ignoreId) return candidate;
  }
  return `${root}-${Date.now()}`;
}

function columns(input: AdminOpportunityInput, companyId: string) {
  return {
    title: input.title,
    companyId,
    type: input.type as never,
    roleCategory: (input.roleCategory ?? "OTHER") as never,
    location: input.location,
    city: input.city,
    country: input.country,
    mode: (input.mode ?? "UNKNOWN") as never,
    salaryMin: input.salaryMin ?? null,
    salaryMax: input.salaryMax ?? null,
    salaryCurrency: input.salaryCurrency,
    salaryPeriod: input.salaryPeriod,
    // The public card prints `salaryRaw` and shows the bare word
    // "Disclosed" when it is absent, so a range typed without a
    // description is turned into a readable line here rather than left
    // for the reader to not get.
    salaryRaw:
      input.salaryRaw ??
      composeSalaryRaw({
        min: input.salaryMin ?? null,
        max: input.salaryMax ?? null,
        currency: input.salaryCurrency ?? null,
        period: input.salaryPeriod ?? null,
      }),
    skills: input.skills ?? [],
    deadline: input.deadline ? new Date(input.deadline) : null,
    postedAt: input.postedAt ? new Date(input.postedAt) : null,
    experienceLevel: (input.experienceLevel ?? "UNKNOWN") as never,
    gradBatches: input.gradBatches ?? [],
    degrees: input.degrees ?? [],
    branches: input.branches ?? [],
    descriptionText: input.descriptionText,
    descriptionHtml: input.descriptionHtml,
    applicationUrl: input.applicationUrl,
  };
}

export async function createOpportunity(
  input: AdminOpportunityInput,
  userId: string,
): Promise<{ id: string; slug: string }> {
  const db = getPrisma();
  const companyId = await ensureCompany(input);
  const publication = input.publication ?? "DRAFT";

  const row = await db.opportunity.create({
    data: {
      ...columns(input, companyId),
      slug: await uniqueSlug(`${input.title}-${input.companyName}`),
      adminManaged: true,
      createdByUserId: userId,
      updatedByUserId: userId,
      publication: publication as never,
      publishedAt: publication === "PUBLISHED" ? new Date() : null,
      /*
       * An admin listing is ACTIVE, not NEW. `NEW` means "a source showed
       * us this for the first time in the last sync" and drives the
       * "recently discovered" surfaces; a hand-written row never had a
       * first sighting.
       */
      lifecycle: "ACTIVE" as never,
      // Nothing here was fetched, so there is no content to hash. Leaving
      // it null also means a later source merge cannot mistake this row
      // for one whose content it has already seen.
      contentHash: null,
      lastSeenAt: new Date(),
      lastVerifiedAt: new Date(),
    },
    select: { id: true, slug: true },
  });

  return row;
}

export async function updateOpportunity(
  id: string,
  input: AdminOpportunityInput,
  userId: string,
): Promise<{ id: string; slug: string } | null> {
  const db = getPrisma();

  const existing = await db.opportunity.findUnique({
    where: { id },
    select: { id: true, adminManaged: true, publication: true, publishedAt: true },
  });
  if (!existing) return null;

  const companyId = await ensureCompany(input);
  const publication = input.publication ?? existing.publication;

  const row = await db.opportunity.update({
    where: { id },
    data: {
      ...columns(input, companyId),
      updatedByUserId: userId,
      publication: publication as never,
      // First publish stamps the time; re-publishing something that was
      // already live does not reset it, or "recently added" would lie
      // every time a typo was fixed.
      ...(publication === "PUBLISHED" && !existing.publishedAt
        ? { publishedAt: new Date() }
        : {}),
    },
    select: { id: true, slug: true },
  });

  return row;
}

/**
 * Move a listing between draft, published and archived.
 *
 * Archiving is the reversible one and is what the UI offers by default;
 * deletion is separate and permanent.
 */
export async function setPublication(
  id: string,
  state: PublicationStateValue,
  userId: string,
): Promise<boolean> {
  const db = getPrisma();
  const existing = await db.opportunity.findUnique({
    where: { id },
    select: { publishedAt: true },
  });
  if (!existing) return false;

  await db.opportunity.update({
    where: { id },
    data: {
      publication: state as never,
      updatedByUserId: userId,
      ...(state === "PUBLISHED" && !existing.publishedAt
        ? { publishedAt: new Date() }
        : {}),
    },
  });
  return true;
}

/**
 * Permanently remove an admin-created listing.
 *
 * Refuses rows that came from a source: deleting one of those only makes
 * the next sync recreate it, so the request would appear to work and then
 * undo itself. Archiving is the right action there, and the API says so.
 */
export async function deleteOpportunity(
  id: string,
): Promise<{ ok: true } | { ok: false; reason: "not-found" | "not-admin-managed" }> {
  const db = getPrisma();
  const existing = await db.opportunity.findUnique({
    where: { id },
    select: { adminManaged: true },
  });
  if (!existing) return { ok: false, reason: "not-found" };
  if (!existing.adminManaged) return { ok: false, reason: "not-admin-managed" };

  /*
   * Saved lists and applications reference this row. Removing those is
   * the point of a delete, but it is also someone's shortlist — which is
   * why the UI routes everything it can to archive instead.
   */
  await db.$transaction([
    db.savedOpportunity.deleteMany({ where: { opportunityId: id } }),
    db.application.deleteMany({ where: { opportunityId: id } }),
    db.opportunitySource.deleteMany({ where: { opportunityId: id } }),
    db.opportunity.delete({ where: { id } }),
  ]);

  return { ok: true };
}

/* -------------------------------- reads --------------------------------- */

export interface AdminListFilters {
  q?: string | null;
  publication?: PublicationStateValue | null;
  type?: OpportunityTypeValue | null;
  adminOnly?: boolean;
  limit?: number;
  offset?: number;
}

const ADMIN_SELECT = {
  id: true,
  slug: true,
  title: true,
  type: true,
  roleCategory: true,
  location: true,
  city: true,
  country: true,
  mode: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  salaryPeriod: true,
  salaryRaw: true,
  skills: true,
  deadline: true,
  postedAt: true,
  experienceLevel: true,
  gradBatches: true,
  degrees: true,
  branches: true,
  descriptionText: true,
  descriptionHtml: true,
  applicationUrl: true,
  publication: true,
  publishedAt: true,
  adminManaged: true,
  lifecycle: true,
  createdAt: true,
  updatedAt: true,
  company: { select: { name: true, slug: true, logoUrl: true, website: true } },
} satisfies Prisma.OpportunitySelect;

export async function listForAdmin(filters: AdminListFilters) {
  const db = getPrisma();
  const limit = Math.min(Math.max(filters.limit ?? 25, 1), 100);
  const offset = Math.max(filters.offset ?? 0, 0);

  const where: Prisma.OpportunityWhereInput = {
    ...(filters.adminOnly ? { adminManaged: true } : {}),
    ...(filters.publication ? { publication: filters.publication as never } : {}),
    ...(filters.type ? { type: filters.type as never } : {}),
    ...(filters.q
      ? {
          OR: [
            { title: { contains: filters.q, mode: "insensitive" } },
            { company: { name: { contains: filters.q, mode: "insensitive" } } },
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    db.opportunity.findMany({
      where,
      select: ADMIN_SELECT,
      orderBy: { updatedAt: "desc" },
      skip: offset,
      take: limit,
    }),
    db.opportunity.count({ where }),
  ]);

  return { items, total, limit, offset, hasMore: offset + items.length < total };
}

/** One listing, drafts included. Only ever called behind `requireAdmin`. */
export async function getForAdmin(id: string) {
  return getPrisma().opportunity.findUnique({ where: { id }, select: ADMIN_SELECT });
}

/** Counts for the dashboard tiles. */
export async function adminCounts() {
  const db = getPrisma();
  const [drafts, published, archived, adminTotal] = await Promise.all([
    db.opportunity.count({ where: { adminManaged: true, publication: "DRAFT" as never } }),
    db.opportunity.count({
      where: { adminManaged: true, publication: "PUBLISHED" as never },
    }),
    db.opportunity.count({
      where: { adminManaged: true, publication: "ARCHIVED" as never },
    }),
    db.opportunity.count({ where: { adminManaged: true } }),
  ]);
  return { drafts, published, archived, adminTotal };
}
