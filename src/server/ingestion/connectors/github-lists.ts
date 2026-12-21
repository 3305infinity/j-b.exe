import { SOURCE_META, type SourceMeta } from "@/lib/sources/catalog";
import { resolveCountry } from "@/server/ingestion/country";
import { classifyIndiaRelevance } from "@/server/ingestion/india-relevance";
import { clean, repairMojibake } from "@/server/ingestion/text";
import { cleanApplicationUrl } from "@/server/ingestion/connectors/github-jobs";
import type {
  ConnectorContext,
  ConnectorResult,
  HttpClient,
  JobConnector,
  RawJob,
} from "@/server/ingestion/types";

/**
 * Opportunity lists published in public repositories, in whatever format
 * the maintainers publish them in.
 *
 * The sibling of `github-jobs.ts`, which reads one specific JSON schema
 * (Simplify's). This module reads the rest: two lists that publish only a
 * rendered Markdown table, and two that publish their own JSON.
 *
 * Everything after the format is shared — India scoping, identity, URL
 * cleaning, the refusal to convert an empty read into an empty list — so
 * the two readers differ only in how they turn bytes into a `ListRow`.
 *
 * ## Why read a rendered table at all
 *
 * Because of what the structured alternatives turned out to contain. The
 * feed-expansion audit measured seven candidate repositories:
 *
 *  - The two Simplify lists we already read carry 8,201 open listings and
 *    **one** that states any India eligibility. They are US lists.
 *  - `vanshb03/Summer2027-Internships` and `vanshb03/New-Grad-2027` do
 *    publish JSON, at the same path and in the same shape — and every one
 *    of their 3,873 open listings has its `url` rewritten to a
 *    `go.vansh.nyc` short link. Those are not employer postings: one
 *    sampled link resolved through two redirects to
 *    `shopify.com/careers`, a careers index rather than the job. Storing
 *    them would break the application-URL rung of the dedupe ladder and
 *    give the reader a worse apply route than the one we already hold.
 *  - `zapplyjobs/*` publishes good data under terms that forbid
 *    resubmitting the listings to third-party aggregators, which is what
 *    this product is. That needs their permission, not a parser.
 *
 * Which leaves the two lists here. They are Markdown, and Markdown is the
 * weaker contract — but they are the only candidates that carry India at
 * all, and the India rows link to the employer's own posting.
 *
 * ## The contract this makes with a fragile format
 *
 * A rendered table can be restyled at any time, so the parser refuses to
 * guess. It locates a header row, maps columns **by their names**, and
 * reads cells by name thereafter. A file whose header it cannot find
 * yields nothing and says so; a run that yields nothing from every file
 * throws, so the source fails loudly instead of quietly reporting that a
 * list went empty — which is the failure that would retire every listing
 * the feed owns.
 *
 * ## Only the India rows
 *
 * Both lists are mostly not about India — `speedyapply` carries 1,436
 * international rows of which 156 name an Indian location. The rest
 * overlap the territory Simplify already covers, and would arrive here
 * through a Markdown parser rather than a JSON one, which is the worse
 * path to the same listing. So each row is placed by the shared
 * `classifyIndiaRelevance`, on the location the list itself prints, and
 * anything it cannot place as India-related is skipped.
 *
 * That filter is the connector's scope, not a claim about the rows: a
 * skipped row is not asserted to be non-Indian, it is asserted to be
 * outside what this source was added to supply.
 *
 * ## The second audit, and why two more lists read JSON
 *
 * A later pass measured five India-focused repositories. Two were
 * rejected for the `vanshb03` reason — every link points at the list's
 * own domain rather than the employer:
 *
 *  - `itjayesh/fresher-jobs-india` sends all 320 rows to `nextknock.in`
 *    with a `utm_campaign`, and a sampled link resolved with no redirect
 *    to their own job page. It had also not been pushed for six weeks.
 *  - `Tivrin/india-fresher-off-campus-jobs-2026` sends all 310 rows to
 *    `tivrin.com`, and prints "See listing" where the pay would be.
 *
 * `lampzi/New-Grad-Jobs-India` was already read here. The remaining two
 * both publish structured data next to the table, and that data is
 * strictly better than the table rendered from it:
 *
 *  - `FresherFlow/India-Jobs-Internships` publishes `data/jobs.json`,
 *    which the README itself links as the project's data endpoint. It
 *    carries an explicit `status` of `PUBLISHED` or `EXPIRED` — the only
 *    candidate of the seven that states closure at all — plus the
 *    passout years and experience band that decide eligibility.
 *  - `dreamworkhq/Open-Tech-Internships-2027` publishes
 *    `data/international-listings.json` under MIT, carrying an ISO
 *    `locationCountryCode` per record. That is the listing stating its
 *    own country, which is exactly what this module needs and what a
 *    file named `india.md` cannot supply: a row's presence in an
 *    India-focused file is the maintainer's filing decision, not a
 *    statement about the job.
 *
 * Reading the JSON is therefore not a shortcut around the table. It is
 * the difference between knowing a listing is closed and guessing, and
 * between a country that was stated and one that was inferred.
 */

interface MarkdownFeed {
  repo: string;
  branch: string;
  /**
   * Every file to read, with what kind of posting each one is *for*.
   *
   * Per file rather than per feed because one repository can publish
   * both: speedyapply's `INTERN_INTL.md` is internships and its
   * `NEW_GRAD_INTL.md` is not, and typing the first as full-time would
   * be the list's own scope ignored. A title saying otherwise still
   * wins — `classifyType` reads the title first.
   */
  paths: { path: string; employmentType: string }[];
  /** The single board this source serves. */
  board: string;
  /** Column headings, lower-cased, as the file prints them. */
  columns: {
    company: string;
    title: string;
    location: string;
    /** The cell carrying the apply link. */
    apply: string;
    /** Relative age, e.g. "5d". Recorded, never converted to a date. */
    age?: string;
  };
  /**
   * Hosts belonging to the list itself. A link to one of these is the
   * list's own page for the row — a "Save on lampzi.com" button — and is
   * never the employer's posting, so it can never become the apply URL.
   */
  ownHosts: string[];
  attribution: string;
}

const FEEDS: Record<string, MarkdownFeed> = {
  speedyapply: {
    repo: "speedyapply/2027-SWE-College-Jobs",
    branch: "main",
    /*
     * The two international files only. `NEW_GRAD_USA.md` is, by its own
     * name, the one file guaranteed to hold nothing this source exists
     * to add, and reading it would mean parsing 258KB to discard it.
     */
    paths: [
      { path: "NEW_GRAD_INTL.md", employmentType: "Full-time" },
      { path: "INTERN_INTL.md", employmentType: "Internship" },
    ],
    board: "intl",
    columns: {
      company: "company",
      title: "position",
      location: "location",
      apply: "posting",
      age: "age",
    },
    ownHosts: ["speedyapply.com", "i.imgur.com", "img.shields.io"],
    attribution:
      "Listed by 2027 SWE College Jobs, maintained by SpeedyApply (github.com/speedyapply/2027-SWE-College-Jobs).",
  },
  lampzi: {
    repo: "lampzi/New-Grad-Jobs-India",
    branch: "main",
    paths: [{ path: "README.md", employmentType: "Full-time" }],
    board: "india",
    columns: {
      company: "company",
      title: "role",
      location: "location",
      apply: "links",
      age: "posted",
    },
    ownHosts: ["lampzi.com", "img.shields.io"],
    attribution:
      "Listed by New Grad Jobs India (github.com/lampzi/New-Grad-Jobs-India).",
  },
};

function rawUrl(feed: MarkdownFeed, path: string): string {
  return `https://raw.githubusercontent.com/${feed.repo}/${feed.branch}/${path}`;
}

/**
 * A table cell reduced to its text.
 *
 * Both lists wrap cells in markup — `<a href><strong>Google</strong></a>`
 * in one, `**Wipro**` in the other — and the company name is the text
 * inside it. HTML tags go first so their attributes cannot survive as
 * text, then Markdown emphasis, then entities and images.
 */
export function cellText(cell: string): string {
  return clean(
    cell
      // An image is a button, not a word. Dropped before the link around
      // it, so `[![Apply](img)](url)` does not leave "Apply" behind.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/<img\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      // `[text](url)` keeps the text.
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`]+/g, "")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " "),
  ) ?? "";
}

/**
 * The employer's posting URL from a cell, or null.
 *
 * Takes the first absolute link that is not the list's own site. Both
 * formats put the employer first and their own "save" link second, but
 * the filter is on the host rather than the order, because order is a
 * styling decision and the host is a fact.
 */
export function cellApplyUrl(cell: string, ownHosts: string[]): string | null {
  const candidates: string[] = [];

  for (const match of cell.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
    if (match[1]) candidates.push(match[1]);
  }
  for (const match of cell.matchAll(/\]\(([^)\s]+)/g)) {
    if (match[1]) candidates.push(match[1]);
  }
  for (const match of cell.matchAll(/https?:\/\/[^\s"'<>)|\]]+/g)) {
    candidates.push(match[0]);
  }

  for (const candidate of candidates) {
    const cleaned = cleanApplicationUrl(candidate);
    if (!cleaned) continue;
    const host = new URL(cleaned).hostname.toLowerCase().replace(/^www\./, "");
    if (ownHosts.some((own) => host === own || host.endsWith(`.${own}`))) {
      continue;
    }
    return cleaned;
  }

  return null;
}

/** `| a | b |` into `["a", "b"]`, without the empty edges. */
function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|");
}

function isSeparator(line: string): boolean {
  return /^\s*\|[\s:|-]+\|\s*$/.test(line);
}

/**
 * An employer's name without the list's own typography.
 *
 * `lampzi` marks rows it considers hot with a flame, so the cell reads
 * "🔥 PhonePe". That emoji is the list's editorial, not part of the
 * company's name, and carrying it through would create "🔥 PhonePe" as a
 * separate company from "PhonePe" — which is both wrong and the kind of
 * wrong that splits one employer's listings in two.
 *
 * Only leading and trailing symbols are removed, and only when a letter
 * or digit remains. A name that is genuinely punctuation keeps it.
 */
export function stripDecoration(name: string): string {
  const stripped = name
    .replace(/^[^\p{L}\p{N}]+/u, "")
    .replace(/[^\p{L}\p{N})\].]+$/u, "")
    .trim();
  return /[\p{L}\p{N}]/u.test(stripped) ? stripped : name;
}

/**
 * One listing, after the format has been read off it.
 *
 * The first five fields are everything a Markdown table can state. The
 * rest are what a JSON feed can state in addition, and are optional
 * precisely so that "the table did not say" and "the feed said no" stay
 * distinguishable — an absent `countryCode` means unknown, not non-India.
 */
export interface ListRow {
  company: string;
  title: string;
  location: string;
  apply: string;
  /** Relative age as the list printed it. Recorded, never made a date. */
  age: string | null;
  /** A country the record itself stated, ISO-2 or a name. */
  countryCode?: string | null;
  /** The record's own words for on-site/hybrid/remote. */
  workMode?: string | null;
  /**
   * The record stating it is open worldwide, and therefore to India.
   * Only ever set from a field that says so; never from a repo's focus.
   */
  openToIndia?: boolean;
  /** ISO 8601, when the record stated one. Never derived from `age`. */
  postedAt?: string;
  /**
   * The kind of posting, when the record itself typed it. Markdown rows
   * leave it unset and take the file's type instead, because a table
   * cannot say; a JSON record that carries a `type` field can.
   */
  employmentType?: string;
  /** Extra lines for the description, already phrased by the reader. */
  facts?: string[];
}

/** The historical name, kept because the Markdown reader produces these. */
export type MarkdownRow = ListRow;

/**
 * Every data row of every table in one file, by column name.
 *
 * A file can contain several tables — `speedyapply` prints one per
 * section — so the header map is rebuilt whenever a new header row
 * appears rather than read once at the top.
 */
export function parseTables(
  markdown: string,
  feed: MarkdownFeed,
): { rows: MarkdownRow[]; headersFound: number; skipped: number } {
  const lines = markdown.split(/\r?\n/);
  const wanted = feed.columns;

  let index: Record<string, number> | null = null;
  let headersFound = 0;
  let skipped = 0;
  const rows: MarkdownRow[] = [];

  for (const line of lines) {
    if (!line.trim().startsWith("|")) {
      // A paragraph ends the table it followed.
      if (line.trim() !== "") index = null;
      continue;
    }
    if (isSeparator(line)) continue;

    const cells = splitRow(line);
    const names = cells.map((c) => cellText(c).toLowerCase());

    // A header row is one that names every column we need.
    const looksLikeHeader = [
      wanted.company,
      wanted.title,
      wanted.location,
      wanted.apply,
    ].every((name) => names.includes(name));

    if (looksLikeHeader) {
      index = {};
      names.forEach((name, i) => {
        if (index && !(name in index)) index[name] = i;
      });
      headersFound++;
      continue;
    }

    if (!index) continue;

    const at = (name: string | undefined): string =>
      name === undefined || index![name] === undefined
        ? ""
        : (cells[index![name]!] ?? "");

    const company = stripDecoration(cellText(at(wanted.company)));
    const title = cellText(at(wanted.title));
    const location = cellText(at(wanted.location));
    const apply = cellApplyUrl(at(wanted.apply), feed.ownHosts);

    if (!company || !title || !apply) {
      skipped++;
      continue;
    }

    rows.push({
      company,
      title,
      location,
      apply,
      age: cellText(at(wanted.age)) || null,
    });
  }

  return { rows, headersFound, skipped };
}

/**
 * Parameters that say where a click came from, not which job it is.
 *
 * Separate from `TRACKING_PARAMS`, which `cleanApplicationUrl` has
 * already stripped from the URL itself before this sees it. These are
 * referral credits that are kept in the stored link — several of these
 * boards pay on them, and the lists are run by volunteers who ask to be
 * credited — but must not enter the identity, or the same posting linked
 * with and without one would become two listings.
 */
const NON_IDENTIFYING_PARAMS = new Set([
  "src",
  "source",
  "gh_src",
  "lever-source[]",
  "sl_source",
  "trk",
  "igbtracker",
  "lb",
]);

/**
 * The listing's own identifier.
 *
 * These lists publish no id, so the application URL is the identity.
 *
 * ## Why the query is part of it
 *
 * It used to not be, on the reasoning that the same posting appears with
 * and without a `src` parameter. That was true, and the conclusion drawn
 * from it was wrong: a great many employer boards put the job id *in* the
 * query, so dropping the whole query merged jobs that merely share a
 * board. Measured across the four lists on 2026-12-21, the path-only rule
 * collapsed 37 distinct postings — `stripe.com/jobs/search?gh_jid=…`
 * alone put eleven different jobs under one identity, and
 * `app.pyjamahr.com/careers?job_id=…` put every PyjamaHR role in the feed
 * under another. Those listings were not duplicates; they were lost.
 *
 * So the query is kept, minus the handful of parameters that genuinely
 * name a referrer rather than a job, and the keys are sorted so that two
 * orderings of the same parameters are one identity. The fragment is kept
 * for the same reason the query is: `careers.oracle.com/jobs/#…/job/353648`
 * carries its id there and nowhere else.
 *
 * Including the query is the safer error. A parameter wrongly kept splits
 * one job into two ids, which close-missing repairs on the next run; a
 * parameter wrongly dropped merges two jobs into one id, and the second
 * job is never stored at all.
 *
 * The stored `applicationUrl` is unaffected either way — it keeps
 * everything `cleanApplicationUrl` left on it.
 */
export function externalIdFor(applyUrl: string): string {
  const url = new URL(applyUrl);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "").toLowerCase();

  const keys = [...url.searchParams.keys()]
    .filter((key) => !NON_IDENTIFYING_PARAMS.has(key.toLowerCase()))
    .sort();
  const query = keys
    .map((key) => `${key.toLowerCase()}=${(url.searchParams.get(key) ?? "").toLowerCase()}`)
    .join("&");

  const fragment = url.hash.replace(/^#/, "").toLowerCase();

  return `${host}${path}${query ? `?${query}` : ""}${fragment ? `#${fragment}` : ""}`;
}

function describe(row: ListRow, feed: { attribution: string }): string {
  const lines: string[] = [];

  if (row.location) lines.push(`Location, as listed: ${row.location}.`);

  /*
   * The age is recorded as the list's own words and never converted into
   * a posting date. "5d" is the list's estimate of when the employer
   * posted, not the employer's statement, and turning it into an ISO
   * date would present a number we derived as a fact we were told.
   * `postedAt` is therefore left unset, and the freshness machinery
   * correctly treats these as undated.
   */
  if (row.age) {
    lines.push(`Listed as posted ${row.age} ago, by the list's own count.`);
  }

  for (const fact of row.facts ?? []) lines.push(fact);

  lines.push(
    "This entry is a community listing, not the employer's own text. Open the original posting for the full description.",
  );
  lines.push(feed.attribution);

  return lines.join("\n");
}

/**
 * India as the row itself states it. Never inferred from the list's focus.
 *
 * A stated country is handed to the classifier as a country rather than
 * resolved here, because `classifyIndiaRelevance` treats a two-letter
 * code in a field the feed labelled "country" as unambiguous — which it
 * is — while the same two letters loose in location text are not.
 *
 * `openToIndia` is the one short-circuit, and it is only ever set from a
 * field in which the feed said the role is open worldwide. A row in a
 * file named `india.md` does not set it; being filed under India is the
 * maintainer's decision about the list, not the employer's about the job.
 */
export function isIndiaRelevant(row: ListRow): boolean {
  if (row.openToIndia) return true;

  const verdict = classifyIndiaRelevance({
    location: row.location || null,
    country: row.countryCode ?? (row.location ? resolveCountry(row.location) : null),
    workMode: row.workMode ?? undefined,
    title: row.title,
    description: row.location,
  });
  return (
    verdict.relevance === "india" ||
    verdict.relevance === "remote-india" ||
    verdict.relevance === "global-india-eligible"
  );
}

export function toJob(
  row: ListRow,
  feed: { attribution: string },
  employmentType: string,
): RawJob {
  return {
    externalId: externalIdFor(row.apply),
    /*
     * These lists render a table and link straight out; there is no
     * per-posting page of their own, so the employer's posting is the
     * canonical page as well as the apply route.
     */
    externalUrl: row.apply,
    applicationUrl: row.apply,
    title: row.title,
    companyName: row.company,
    location: row.location || undefined,
    employmentType: row.employmentType ?? employmentType,
    postedAt: row.postedAt,
    descriptionText: describe(row, feed),
    raw: row as unknown as Record<string, unknown>,
  };
}

/**
 * Shape one list's files into jobs.
 *
 * Exported so the verification script can exercise the parser against
 * fixtures without reaching the network.
 */
export function parseFiles(
  files: { path: string; markdown: string; employmentType: string }[],
  feed: MarkdownFeed,
  limit: number,
): ConnectorResult {
  const jobs: RawJob[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];

  let totalRows = 0;
  let notIndia = 0;
  let malformed = 0;
  let duplicates = 0;
  let filesWithNoTable = 0;

  for (const file of files) {
    const { rows, headersFound, skipped } = parseTables(file.markdown, feed);
    malformed += skipped;
    totalRows += rows.length;

    if (headersFound === 0) {
      filesWithNoTable++;
      warnings.push(
        `${file.path}: no table header naming ${Object.values(feed.columns).join(", ")} — the file's layout has changed.`,
      );
      continue;
    }

    for (const row of rows) {
      if (!isIndiaRelevant(row)) {
        notIndia++;
        continue;
      }

      const job = toJob(row, feed, file.employmentType);
      if (seen.has(job.externalId)) {
        duplicates++;
        continue;
      }
      seen.add(job.externalId);

      jobs.push(job);
      if (jobs.length >= limit) break;
    }
    if (jobs.length >= limit) break;
  }

  if (filesWithNoTable === files.length) {
    // Every file unreadable is a format change, not an empty list. An
    // empty success here would retire everything the source owns.
    throw new Error(
      `${feed.repo}: none of ${files.length} file(s) contained a table this parser recognises.`,
    );
  }

  warnings.push(
    `${totalRows} row(s) read; ${notIndia} did not state an Indian location or eligibility and are outside this source's scope.`,
  );
  if (malformed > 0) {
    warnings.push(
      `${malformed} row(s) lacked a company, a title or an employer link.`,
    );
  }
  if (duplicates > 0) {
    warnings.push(`${duplicates} row(s) repeated a posting already read.`);
  }

  if (jobs.length === 0) {
    throw new Error(
      `${feed.repo}: ${totalRows} row(s) read but none stated an Indian location. ` +
        "Treated as a failure rather than an empty list, so nothing is retired on it.",
    );
  }

  return { jobs, warnings };
}

async function readAll(
  feed: MarkdownFeed,
  http: HttpClient,
  signal?: AbortSignal,
): Promise<{ path: string; markdown: string; employmentType: string }[]> {
  const files: { path: string; markdown: string; employmentType: string }[] =
    [];
  for (const entry of feed.paths) {
    files.push({
      path: entry.path,
      employmentType: entry.employmentType,
      markdown: await http.getText(rawUrl(feed, entry.path), { signal }),
    });
  }
  return files;
}

function createMarkdownConnector(
  meta: SourceMeta,
  feed: MarkdownFeed,
): JobConnector {
  return {
    meta,

    validateBoard(boardIdentifier) {
      if (boardIdentifier.trim().toLowerCase() !== feed.board) {
        return {
          ok: false,
          reason: `${feed.repo} is one list, so the only board is "${feed.board}".`,
        };
      }
      return { ok: true };
    },

    async probeBoard(_boardIdentifier: string, http: HttpClient) {
      try {
        const files = await readAll(feed, http);
        const result = parseFiles(files, feed, Number.MAX_SAFE_INTEGER);
        return { ok: true, jobCount: result.jobs.length };
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
      const files = await readAll(feed, ctx.http, ctx.signal);
      return parseFiles(files, feed, ctx.limit);
    },
  };
}

/* ====================================================================== *
 *                      Lists that publish their own JSON                 *
 * ====================================================================== */

/** Why a record produced no row. Counted and reported, never silent. */
type SkipReason = { skipped: "closed" | "malformed" };

function isSkip(value: ListRow | SkipReason): value is SkipReason {
  return "skipped" in value;
}

interface JsonFeed {
  repo: string;
  branch: string;
  /** The data file, which is not the README. */
  path: string;
  board: string;
  /** The type to assume when a record does not state one. */
  employmentType: string;
  attribution: string;
  /** The records, out of whatever wrapper the file puts them in. */
  select: (parsed: unknown) => unknown[];
  /** One record into a row, or the reason it yielded none. */
  read: (record: Record<string, unknown>) => ListRow | SkipReason;
}

/* ------------------------- reading fields safely ---------------------- */

function str(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? repairMojibake(value) : null;
}

function strings(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => clean(repairMojibake(v)))
    .filter((v): v is string => Boolean(v));
}

function num(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * A date the record stated, or undefined.
 *
 * Undefined rather than today's date: an unparseable or absent timestamp
 * means the feed did not say when this was posted, and substituting the
 * time we happened to read it would turn our own clock into the
 * employer's statement and make every stale listing look fresh.
 */
function statedDate(value: string | null): string | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

const JSON_FEEDS: Record<string, JsonFeed> = {
  fresherflow: {
    repo: "FresherFlow/India-Jobs-Internships",
    branch: "main",
    /*
     * The README links this file itself, as the project's "Data" badge.
     * It is also the only one of the seven audited lists that states
     * whether a role is still open, which is why this source is read
     * from JSON rather than from the table rendered out of it.
     */
    path: "data/jobs.json",
    board: "india",
    employmentType: "Full-time",
    attribution:
      "Listed by India Jobs and Internships, maintained by FresherFlow (github.com/FresherFlow/India-Jobs-Internships).",
    select: (parsed) =>
      Array.isArray((parsed as { jobs?: unknown }).jobs)
        ? ((parsed as { jobs: unknown[] }).jobs)
        : [],

    read(record) {
      /*
       * `EXPIRED` is the list's own word for a role it has closed —
       * 165 of its 310 records on the day this was written, collapsed
       * behind a "Closed roles" fold in the README. Skipping them is
       * what keeps a closed role from being ingested as an open one;
       * because they are then absent from the run, the pipeline's
       * close-missing pass also retires any we stored while they were
       * still open, which is the behaviour we want and get for free.
       */
      const status = str(record, "status")?.toUpperCase();
      if (status && status !== "PUBLISHED") return { skipped: "closed" };

      const company = clean(str(record, "company") ?? "");
      const title = clean(str(record, "title") ?? "");
      const apply = cleanApplicationUrl(str(record, "applyLink") ?? undefined);
      if (!company || !title || !apply) return { skipped: "malformed" };

      const locations = strings(record, "locations");
      const workMode = clean(str(record, "workMode") ?? "");
      const facts: string[] = [];

      if (locations.length > 1) {
        facts.push(`Locations listed: ${locations.join("; ")}.`);
      }
      if (workMode) facts.push(`Work mode, as listed: ${workMode}.`);

      const years = strings(record, "allowedPassoutYears").concat(
        (Array.isArray(record.allowedPassoutYears)
          ? record.allowedPassoutYears
          : []
        )
          .filter((y): y is number => typeof y === "number")
          .map(String),
      );
      if (years.length > 0) {
        facts.push(`Graduating years the list states as eligible: ${years.join(", ")}.`);
      }

      const expMin = num(record, "experienceMin");
      const expMax = num(record, "experienceMax");
      if (expMin !== null || expMax !== null) {
        const band =
          expMin !== null && expMax !== null && expMin !== expMax
            ? `${expMin}–${expMax} years`
            : `${expMin ?? expMax} years`;
        facts.push(`Experience, as listed: ${band}.`);
      }

      const pay = clean(str(record, "salaryRange") ?? "");
      if (pay) {
        const period = clean(str(record, "salaryPeriod") ?? "")?.toLowerCase();
        facts.push(`Pay, as listed: ${pay}${period ? ` (${period})` : ""}.`);
      }

      const skills = strings(record, "requiredSkills");
      if (skills.length > 0) facts.push(`Skills listed: ${skills.join(", ")}.`);

      const tags = strings(record, "tags");
      if (tags.length > 0) facts.push(`Tagged: ${tags.join(", ")}.`);

      const notes = clean(str(record, "notesHighlights") ?? "");
      if (notes) facts.push(`The list's own note: ${notes}`);

      const ats = clean(str(record, "ats") ?? "");
      if (ats) facts.push(`Applications are handled by ${ats}.`);

      /*
       * `dateAdded` is when this list indexed the role, not when the
       * employer posted it, so it is written down as what it is and
       * never used as `postedAt`. Only the 16 records carrying a real
       * `postedAt` get one.
       */
      const added = clean(str(record, "dateAdded") ?? "");
      if (added) facts.push(`Added to this list on ${added}.`);

      return {
        company,
        title,
        location: locations[0] ?? "",
        apply,
        age: null,
        workMode: workMode ?? null,
        postedAt: statedDate(str(record, "postedAt")),
        employmentType:
          str(record, "type")?.toUpperCase() === "INTERNSHIP"
            ? "Internship"
            : undefined,
        facts,
      };
    },
  },

  dreamwork: {
    repo: "dreamworkhq/Open-Tech-Internships-2027",
    branch: "main",
    /*
     * `international/india.md` renders exactly these records filtered to
     * `IN` — 94 rows on the day this was written, matching this file's
     * 94 `IN` records. The JSON is read instead because it carries the
     * country as an ISO code the record states, where the Markdown file
     * carries it only as the name of the file the row was filed under.
     */
    path: "data/international-listings.json",
    board: "india",
    employmentType: "Internship",
    attribution:
      "Listed by Open Tech Internships 2027, maintained by Dreamwork (github.com/dreamworkhq/Open-Tech-Internships-2027), MIT licensed.",
    select: (parsed) =>
      Array.isArray((parsed as { listings?: unknown }).listings)
        ? ((parsed as { listings: unknown[] }).listings)
        : [],

    read(record) {
      const company = clean(str(record, "company") ?? "");
      const title = clean(str(record, "title") ?? "");
      const apply = cleanApplicationUrl(str(record, "url") ?? undefined);
      if (!company || !title || !apply) return { skipped: "malformed" };

      const remoteType = clean(str(record, "remoteType") ?? "");
      const facts: string[] = [];
      if (remoteType) facts.push(`Work mode, as listed: ${remoteType}.`);

      const domain = clean(str(record, "companyDomain") ?? "");
      if (domain) facts.push(`Company domain, as listed: ${domain}.`);

      const globalRemote = record.globalRemote === true;
      if (globalRemote) {
        facts.push("The list marks this role as open to applicants worldwide.");
      }

      return {
        company,
        title,
        location: clean(str(record, "location") ?? "") ?? "",
        apply,
        age: null,
        countryCode: clean(str(record, "locationCountryCode") ?? "") ?? null,
        workMode: remoteType ?? null,
        openToIndia: globalRemote,
        postedAt: statedDate(str(record, "postedAt")),
        facts,
      };
    },
  },
};

/**
 * Shape one JSON list into jobs.
 *
 * Mirrors `parseFiles`: the same India scoping, the same identity, and
 * the same refusal to let an unreadable or India-less read look like a
 * list that simply went empty.
 */
export function parseRecords(
  body: string,
  feed: JsonFeed,
  limit: number,
): ConnectorResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`${feed.repo}: ${feed.path} is not valid JSON.`);
  }

  const records = feed.select(parsed);
  if (records.length === 0) {
    // A shape change, not an empty list. Loud, so nothing is retired.
    throw new Error(
      `${feed.repo}: ${feed.path} contained no records where this reader expects them — the file's shape has changed.`,
    );
  }

  const jobs: RawJob[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];

  let closed = 0;
  let malformed = 0;
  let duplicates = 0;
  let notIndia = 0;
  let unknownPlace = 0;

  for (const entry of records) {
    if (typeof entry !== "object" || entry === null) {
      malformed++;
      continue;
    }

    const row = feed.read(entry as Record<string, unknown>);
    if (isSkip(row)) {
      if (row.skipped === "closed") closed++;
      else malformed++;
      continue;
    }

    if (!isIndiaRelevant(row)) {
      notIndia++;
      // A row that named no country at all is unknown, not non-Indian.
      if (!row.countryCode && !row.location) unknownPlace++;
      continue;
    }

    const job = toJob(row, feed, feed.employmentType);
    if (seen.has(job.externalId)) {
      duplicates++;
      continue;
    }
    seen.add(job.externalId);

    jobs.push(job);
    if (jobs.length >= limit) break;
  }

  warnings.push(
    `${records.length} record(s) read; ${notIndia} did not state an Indian location or eligibility and are outside this source's scope.`,
  );
  if (closed > 0) {
    warnings.push(
      `${closed} record(s) the list marks as closed were skipped and are not ingested as open.`,
    );
  }
  if (malformed > 0) {
    warnings.push(
      `${malformed} record(s) lacked a company, a title or a usable employer link.`,
    );
  }
  if (duplicates > 0) {
    warnings.push(`${duplicates} record(s) repeated a posting already read.`);
  }
  if (unknownPlace > 0) {
    warnings.push(
      `${unknownPlace} record(s) stated no location at all and are recorded as unknown rather than assumed Indian.`,
    );
  }

  if (jobs.length === 0) {
    throw new Error(
      `${feed.repo}: ${records.length} record(s) read but none stated an Indian location. ` +
        "Treated as a failure rather than an empty list, so nothing is retired on it.",
    );
  }

  return { jobs, warnings };
}

function jsonRawUrl(feed: JsonFeed): string {
  return `https://raw.githubusercontent.com/${feed.repo}/${feed.branch}/${feed.path}`;
}

function createJsonConnector(meta: SourceMeta, feed: JsonFeed): JobConnector {
  return {
    meta,

    validateBoard(boardIdentifier) {
      if (boardIdentifier.trim().toLowerCase() !== feed.board) {
        return {
          ok: false,
          reason: `${feed.repo} is one list, so the only board is "${feed.board}".`,
        };
      }
      return { ok: true };
    },

    async probeBoard(_boardIdentifier: string, http: HttpClient) {
      try {
        const body = await http.getText(jsonRawUrl(feed));
        const result = parseRecords(body, feed, Number.MAX_SAFE_INTEGER);
        return { ok: true, jobCount: result.jobs.length };
      } catch (error) {
        return {
          ok: false,
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    },

    async fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult> {
      const body = await ctx.http.getText(jsonRawUrl(feed), {
        signal: ctx.signal,
      });
      return parseRecords(body, feed, ctx.limit);
    },
  };
}

export const fresherFlowConnector = createJsonConnector(
  SOURCE_META.fresherflow,
  JSON_FEEDS.fresherflow!,
);

export const dreamworkConnector = createJsonConnector(
  SOURCE_META.dreamwork,
  JSON_FEEDS.dreamwork!,
);

export const speedyApplyConnector = createMarkdownConnector(
  SOURCE_META.speedyapply,
  FEEDS.speedyapply!,
);

export const lampziConnector = createMarkdownConnector(
  SOURCE_META.lampzi,
  FEEDS.lampzi!,
);

/** Exported for the verification script. */
export const MARKDOWN_FEEDS = FEEDS;
export { JSON_FEEDS, jsonRawUrl };
export { rawUrl as markdownRawUrl };
