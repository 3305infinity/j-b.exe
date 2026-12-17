/**
 * Crawl completeness.
 *
 * This module exists for one reason: **an incomplete crawl must never be
 * allowed to close a listing.**
 *
 * The existing lifecycle logic retires an opportunity when every source
 * stops carrying it. That is correct, and it rests entirely on a
 * assumption nobody states out loud — that when a crawl reports "I saw
 * these fifty listings", it really did see all of them. The moment a
 * crawl can be truncated, rate-limited, time-boxed or half-paginated,
 * that assumption fails silently, and the failure mode is not a crash: it
 * is the catalogue quietly retiring live jobs because page three never
 * loaded.
 *
 * So completeness is tracked explicitly and defaults to *not* complete. A
 * crawl has to earn the right to drive closures by accounting for itself:
 * every page fetched, every pagination cursor resolved, nothing
 * truncated, nothing denied, no transient failure left outstanding.
 *
 * The asymmetry is deliberate. A crawl that is wrongly treated as
 * incomplete costs one stale listing until the next run. A crawl that is
 * wrongly treated as complete deletes real opportunities from the
 * product. Those are not equally bad, so the default is the cheap
 * mistake.
 */

export type IncompleteReason =
  | "not-finished"
  | "fetch-failed"
  | "fetch-denied"
  | "body-truncated"
  | "pagination-unresolved"
  | "page-missing"
  | "extraction-failed"
  | "aborted"
  | "no-pages";

export interface CompletenessReport {
  complete: boolean;
  reasons: IncompleteReason[];
  detail: string[];
  pagesExpected: number;
  pagesFetched: number;
  pagesFailed: number;
  pagesDenied: number;
  truncated: number;
  /** Pagination cursors opened but never closed out. */
  unresolvedPages: number;
}

/**
 * Accumulates the evidence for one crawl of one source.
 *
 * Built as a mutable tracker rather than a pure function because a crawl
 * discovers its own size as it goes: a sitemap index announces children,
 * a feed announces a next page. The tracker lets those be declared when
 * found and settled when fetched, and anything left open at the end is
 * what makes the crawl incomplete.
 */
export class CrawlTracker {
  private readonly expected = new Set<string>();
  private readonly fetched = new Set<string>();
  private readonly failed = new Map<string, string>();
  private readonly denied = new Map<string, string>();
  private readonly truncatedPages = new Set<string>();
  private readonly extractionFailures = new Map<string, string>();
  private finished = false;
  private abortedWith: string | null = null;

  constructor(readonly sourceId: string) {}

  /** Declare a page we are obliged to fetch before claiming completeness. */
  expect(url: string): void {
    if (!this.fetched.has(url)) this.expected.add(url);
  }

  expectAll(urls: readonly string[]): void {
    for (const u of urls) this.expect(u);
  }

  /** A page was fetched successfully. `truncated` comes from the fetcher. */
  succeeded(url: string, truncated = false): void {
    this.expected.delete(url);
    this.fetched.add(url);
    if (truncated) this.truncatedPages.add(url);
  }

  /** Not modified since last time: as good as fetched, and cheaper. */
  notModified(url: string): void {
    this.expected.delete(url);
    this.fetched.add(url);
  }

  failed_(url: string, detail: string): void {
    this.expected.delete(url);
    this.failed.set(url, detail);
  }

  deniedBy(url: string, detail: string): void {
    this.expected.delete(url);
    this.denied.set(url, detail);
  }

  extractionFailed(url: string, detail: string): void {
    this.extractionFailures.set(url, detail);
  }

  /**
   * A page that is legitimately gone.
   *
   * A 404 on a job URL is an answer, not a gap — the posting was taken
   * down. It settles the obligation without counting as a failure.
   */
  gone(url: string): void {
    this.expected.delete(url);
    this.fetched.add(url);
  }

  abort(detail: string): void {
    this.abortedWith = detail;
  }

  finish(): void {
    this.finished = true;
  }

  get pagesFetched(): number {
    return this.fetched.size;
  }

  report(): CompletenessReport {
    const reasons: IncompleteReason[] = [];
    const detail: string[] = [];

    if (this.abortedWith) {
      reasons.push("aborted");
      detail.push(`Crawl aborted: ${this.abortedWith}`);
    }
    if (!this.finished) {
      reasons.push("not-finished");
      detail.push("Crawl never reported completion.");
    }
    if (this.expected.size > 0) {
      reasons.push("pagination-unresolved");
      detail.push(
        `${this.expected.size} page(s) were discovered but never fetched.`,
      );
    }
    if (this.failed.size > 0) {
      reasons.push("fetch-failed");
      for (const [url, why] of [...this.failed].slice(0, 5)) {
        detail.push(`Fetch failed: ${url} — ${why}`);
      }
    }
    if (this.denied.size > 0) {
      reasons.push("fetch-denied");
      for (const [url, why] of [...this.denied].slice(0, 5)) {
        detail.push(`Fetch denied: ${url} — ${why}`);
      }
    }
    if (this.truncatedPages.size > 0) {
      reasons.push("body-truncated");
      detail.push(
        `${this.truncatedPages.size} response(s) hit the size cap and were truncated.`,
      );
    }
    if (this.extractionFailures.size > 0) {
      reasons.push("extraction-failed");
      for (const [url, why] of [...this.extractionFailures].slice(0, 5)) {
        detail.push(`Extraction failed: ${url} — ${why}`);
      }
    }
    if (this.fetched.size === 0) {
      /*
       * Zero pages is never a complete crawl. A source that genuinely has
       * nothing still serves one page saying so, and that page counts.
       */
      reasons.push("no-pages");
      detail.push("No page was fetched at all.");
    }

    return {
      complete: reasons.length === 0,
      reasons,
      detail,
      pagesExpected: this.expected.size + this.fetched.size + this.failed.size + this.denied.size,
      pagesFetched: this.fetched.size,
      pagesFailed: this.failed.size,
      pagesDenied: this.denied.size,
      truncated: this.truncatedPages.size,
      unresolvedPages: this.expected.size,
    };
  }
}

/**
 * The gate the lifecycle pass must consult.
 *
 * Returns the set of external ids a crawl is allowed to treat as "seen",
 * or `null` when the crawl may not drive closures at all. `null` is not
 * an error — it means "this run observed something real, but not enough
 * to prove absence", and the correct response is to ingest what was found
 * and leave every existing listing alone.
 */
export function closureAuthority(
  report: CompletenessReport,
  seenExternalIds: readonly string[],
): { mayClose: false; why: string } | { mayClose: true; seen: readonly string[] } {
  if (!report.complete) {
    return {
      mayClose: false,
      why: `Crawl incomplete (${report.reasons.join(", ")}): ${report.detail[0] ?? "no detail"}`,
    };
  }

  /*
   * A complete crawl that found nothing is the one case worth a second
   * look. It is legitimate — a board really can empty — but it is also
   * exactly what a silently changed page layout looks like, and acting on
   * it would retire the source's entire catalogue in one pass. Proving
   * absence is left to a human.
   */
  if (seenExternalIds.length === 0) {
    return {
      mayClose: false,
      why: "Crawl completed but observed zero listings; refusing to close an entire source on that basis.",
    };
  }

  return { mayClose: true, seen: seenExternalIds };
}
