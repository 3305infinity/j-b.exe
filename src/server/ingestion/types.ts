import type { ConnectorKind, SourceMeta } from "@/lib/sources/catalog";

/**
 * A listing exactly as a source returned it, before any normalisation.
 *
 * Only `externalId`, `externalUrl`, `applicationUrl`, `title` and
 * `companyName` are required. Everything else is optional because real
 * postings are inconsistent, and an absent field must stay absent — the
 * normaliser never fills one in.
 */
export interface RawJob {
  /** The source's own identifier. Stable across syncs. */
  externalId: string;
  /** The source's canonical page for this posting. */
  externalUrl: string;
  /**
   * Where a human actually applies. Preserved verbatim and never
   * synthesised — if the source only gives one URL, both fields carry it.
   */
  applicationUrl: string;

  title: string;
  companyName: string;

  location?: string;
  city?: string;
  country?: string;
  /** Only set when the source says so explicitly. */
  workMode?: "remote" | "hybrid" | "onsite";

  /** Free text from the source, e.g. "Full-time", "Intern", "Contract". */
  employmentType?: string;
  department?: string;

  descriptionHtml?: string;
  descriptionText?: string;

  /** ISO 8601. Omitted when the source gives no date. */
  postedAt?: string;
  /** ISO 8601. Omitted unless the source states a closing date. */
  deadline?: string;

  /** Only populated when the source states both a figure and a period. */
  salary?: {
    min?: number;
    max?: number;
    currency?: string;
    /** "year" | "month" | "hour" — as stated, never inferred. */
    period?: string;
    /** The source's own wording. */
    raw?: string;
  };

  skills?: string[];

  /** Verbatim payload, stored so normalisation can be re-run offline. */
  raw: unknown;
}

export interface BoardRef {
  /** Board token, account slug, or subdomain — whatever the source needs. */
  boardIdentifier: string;
  /** Optional display name, when discovery already knows the company. */
  companyName?: string;
}

export interface ConnectorLogger {
  debug(message: string, context?: Record<string, unknown>): void;
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

export interface HttpClient {
  getJson<T = unknown>(url: string, init?: RequestInit): Promise<T>;
  getText(url: string, init?: RequestInit): Promise<string>;
  /**
   * POST a JSON body and read a JSON reply.
   *
   * Added for Workday, whose listing endpoint is a POST search: the page
   * number, page size and any applied facets travel in the body, so there
   * is no GET form of the request to make instead.
   *
   * Optional so the SSRF-safe client — which is backed by a GET/HEAD-only
   * `safeFetch` — can continue to satisfy this interface honestly rather
   * than growing a method it cannot perform. A connector that needs POST
   * must check for it and say so when it is missing.
   */
  postJson?<T = unknown>(
    url: string,
    body: unknown,
    init?: RequestInit,
  ): Promise<T>;
}

export interface ConnectorContext {
  board: BoardRef;
  http: HttpClient;
  logger: ConnectorLogger;
  /** Hard cap on how many jobs to return from this board. */
  limit: number;
  signal?: AbortSignal;
}

export interface ConnectorResult {
  jobs: RawJob[];
  /** Non-fatal problems: a skipped item, a partial page. */
  warnings: string[];
}

/**
 * The slice of the store a connector's `prepare` may read.
 *
 * Narrow on purpose. A connector that could reach the whole store would
 * be able to write listings directly, and the single path through
 * normalisation, deduplication and lifecycle is the thing that keeps
 * every source behaving identically.
 */
export interface ConnectorStore {
  listDiscoveredCompanies(limit?: number): Promise<
    {
      name: string;
      careersUrl: string;
      detectedAts?: string;
      detectedBoardId?: string;
      evidence?: unknown;
      promotedAt: string | null;
    }[]
  >;
}

/**
 * The contract every source implements.
 *
 * A connector fetches and shapes, and does nothing else. Classification,
 * deduplication, lifecycle and persistence happen centrally so that every
 * source behaves identically and a bug is fixed in one place.
 */
export interface JobConnector {
  readonly meta: SourceMeta;

  /** Reject a malformed board identifier before it reaches the network. */
  validateBoard(boardIdentifier: string): { ok: boolean; reason?: string };

  /**
   * Restore state the connector needs that does not live in its code.
   *
   * Run once per sync, before any board is fetched. Only one source uses
   * it: an employer careers board is fetchable only while its individual
   * access approval is loaded, and approvals are rebuilt from the
   * discovery leads that justified them rather than cached. Without this
   * hook a restarted worker would hold boards whose every fetch is
   * denied, and the denial would look like a broken board rather than a
   * dropped approval.
   *
   * Failing here must not be silent: `runSync` lets it abort the run.
   */
  prepare?(store: ConnectorStore): Promise<void>;

  /**
   * Fetch one board's listings.
   *
   * Throws on a hard failure (network, auth, unexpected shape). Returns
   * warnings for anything survivable.
   */
  fetchJobs(ctx: ConnectorContext): Promise<ConnectorResult>;

  /**
   * Probe whether a board exists and is readable, without a full fetch.
   * Used by company discovery to confirm a detected ATS board.
   */
  probeBoard?(
    boardIdentifier: string,
    http: HttpClient,
  ): Promise<{ ok: boolean; jobCount?: number; reason?: string }>;
}

/** Thrown when a source is reachable but the board does not exist. */
export class BoardNotFoundError extends Error {
  constructor(public readonly boardIdentifier: string) {
    super(`Board not found: ${boardIdentifier}`);
    this.name = "BoardNotFoundError";
  }
}

/** Thrown when a connector has no implementation yet. */
export class ConnectorNotImplementedError extends Error {
  constructor(
    public readonly sourceId: string,
    public readonly accessRequirement: string,
  ) {
    super(`${sourceId} is not implemented: ${accessRequirement}`);
    this.name = "ConnectorNotImplementedError";
  }
}

export type { ConnectorKind, SourceMeta };
