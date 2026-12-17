import type { CompletenessReport } from "@/server/crawler/completeness";

/**
 * Per-crawl metrics.
 *
 * Deliberately records the things that are usually lost: how many pages
 * were *skipped* and why, how many fetches were *denied*, and how many
 * documents we recognised but could not read yet. A crawl report that
 * only counts successes cannot tell "nothing to find" apart from "we were
 * refused forty times", and those call for opposite responses.
 *
 * Shaped to fit the existing source-monitoring tables rather than a new
 * dashboard.
 */

export interface CrawlMetrics {
  sourceId: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;

  /* discovery */
  pagesDiscovered: number;
  pagesFetched: number;
  pagesNotModified: number;
  pagesSkipped: number;
  pagesDenied: number;
  pagesFailed: number;

  /* extraction */
  opportunitiesExtracted: number;
  extractionFailures: number;
  ocrRequired: number;
  jsRenderRequired: number;

  /* catalogue */
  created: number;
  updated: number;
  unchanged: number;
  duplicates: number;
  rejected: number;
  rejectionReasons: Record<string, number>;

  /* lifecycle */
  closed: number;
  closureWithheld: boolean;
  closureWithheldWhy?: string;

  /* transport */
  retries: number;
  authorizationDenials: number;
  httpStatuses: Record<string, number>;
  totalFetchMs: number;

  completeness?: CompletenessReport;
  nextCrawlAt?: string;
}

export function newMetrics(sourceId: string): CrawlMetrics {
  return {
    sourceId,
    startedAt: new Date().toISOString(),
    pagesDiscovered: 0,
    pagesFetched: 0,
    pagesNotModified: 0,
    pagesSkipped: 0,
    pagesDenied: 0,
    pagesFailed: 0,
    opportunitiesExtracted: 0,
    extractionFailures: 0,
    ocrRequired: 0,
    jsRenderRequired: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    duplicates: 0,
    rejected: 0,
    rejectionReasons: {},
    closed: 0,
    closureWithheld: false,
    retries: 0,
    authorizationDenials: 0,
    httpStatuses: {},
    totalFetchMs: 0,
  };
}

export function countStatus(m: CrawlMetrics, status: number | string): void {
  const key = String(status);
  m.httpStatuses[key] = (m.httpStatuses[key] ?? 0) + 1;
}

export function countRejection(m: CrawlMetrics, reason: string): void {
  m.rejected++;
  m.rejectionReasons[reason] = (m.rejectionReasons[reason] ?? 0) + 1;
}

export function finishMetrics(m: CrawlMetrics): CrawlMetrics {
  m.finishedAt = new Date().toISOString();
  m.durationMs = Date.parse(m.finishedAt) - Date.parse(m.startedAt);
  return m;
}

/**
 * One line a human can read in a log.
 *
 * Mentions withheld closures prominently: that is the signal that a
 * source looks healthy but is not trustworthy enough to retire listings,
 * and it is the thing most worth noticing early.
 */
export function summarize(m: CrawlMetrics): string {
  const bits = [
    `${m.sourceId}:`,
    `${m.pagesFetched} fetched`,
    m.pagesNotModified ? `${m.pagesNotModified} unchanged(304)` : "",
    m.pagesDenied ? `${m.pagesDenied} denied` : "",
    m.pagesFailed ? `${m.pagesFailed} failed` : "",
    `${m.opportunitiesExtracted} extracted`,
    `${m.created} new`,
    `${m.updated} updated`,
    m.duplicates ? `${m.duplicates} dup` : "",
    m.rejected ? `${m.rejected} rejected` : "",
    m.ocrRequired ? `${m.ocrRequired} need OCR` : "",
    m.jsRenderRequired ? `${m.jsRenderRequired} need JS` : "",
    m.closureWithheld ? `CLOSURES WITHHELD (${m.closureWithheldWhy ?? ""})` : `${m.closed} closed`,
  ];
  return bits.filter(Boolean).join(" ");
}
