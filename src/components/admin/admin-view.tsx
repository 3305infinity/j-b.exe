"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Building2,
  ClipboardList,
  CheckCircle2,
  Database,
  Lock,
  Play,
  RefreshCw,
  Search,
  Server,
  XCircle,
} from "lucide-react";

import { useToast } from "@/components/providers/toast-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardTitle,
  EmptyState,
  PageHeader,
  Skeleton,
  StatTile,
} from "@/components/ui/surface";
import type { ConnectorKind, SourceMeta } from "@/lib/sources/catalog";
import { cn } from "@/lib/utils";

interface BoardRow {
  id: string;
  boardIdentifier: string;
  enabled: boolean;
  lastJobCount: number;
  consecutiveFailures: number;
  lastError?: string | null;
  lastSuccessfulSyncAt?: string | null;
}

interface SourceRow {
  id: string;
  label: string;
  kind: string;
  enabled: boolean;
  health: string;
  consecutiveFailures: number;
  lastSuccessfulSyncAt?: string | null;
  lastError?: string | null;
  accessRequirement?: string | null;
  complianceNote?: string | null;
  meta: SourceMeta | null;
  boards: BoardRow[];
}

interface RunRow {
  id: string;
  sourceId: string;
  status: string;
  startedAt: string;
  durationMs?: number | null;
  itemsFetched: number;
  itemsCreated: number;
  itemsUpdated: number;
  itemsClosed: number;
  itemsRejected: number;
  duplicatesMerged: number;
  warnings: string[];
  error?: string | null;
}

interface Stats {
  environment: { database: boolean; queue: boolean; store: string };
  catalog: {
    total: number;
    byLifecycle: Record<string, number>;
    bySource: Record<string, number>;
    multiSource: number;
  };
  sources: SourceRow[];
  staleSourceIds: string[];
  runs: RunRow[];
  discovered: {
    id: string;
    name: string;
    careersUrl: string;
    detectedAts?: string;
    detectedBoardId?: string;
    confidence: number;
    discoveredVia: string;
    promotedAt: string | null;
  }[];
}

/** One request's answer, mirroring `DiscoverResponse` on the server. */
interface DiscoverResult {
  requestedUrl: string;
  checkedAt: string;
  status:
    | "detected"
    | "opportunity_page"
    | "unsupported_ats"
    | "unreachable"
    | "no_ats";
  detected: boolean;
  title: string;
  message: string;
  detection?: {
    sourceId: string;
    boardIdentifier: string;
    confidence: number;
    evidence: string;
    verified?: boolean;
    jobCount?: number;
  };
  platform?: {
    sourceId: string;
    label: string;
    integrated: boolean;
    accessRequirement: string | null;
    blockerStatus: string | null;
    reference?: string;
  };
  recorded: boolean;
}

/**
 * The state of the discovery panel.
 *
 * A discriminated union rather than a result plus a boolean, because the
 * bug being fixed here was precisely a stale result rendered as though it
 * belonged to the request in flight. There is no state in which a result
 * and a pending URL both exist.
 */
type DiscoverState =
  | { phase: "idle" }
  | { phase: "running"; url: string }
  | { phase: "done"; result: DiscoverResult }
  | { phase: "error"; url: string; message: string };

/** How each outcome is coloured. Failure and "not a careers page" differ. */
const DISCOVER_STYLE: Record<DiscoverResult["status"], string> = {
  detected: "border-emerald-400/30 bg-emerald-400/[0.07]",
  opportunity_page: "border-sky-400/30 bg-sky-400/[0.07]",
  unsupported_ats: "border-amber-400/30 bg-amber-400/[0.07]",
  unreachable: "border-amber-400/30 bg-amber-400/[0.07]",
  no_ats: "border-line bg-foreground/[0.03]",
};

const DISCOVER_LABEL: Record<DiscoverResult["status"], string> = {
  detected: "ATS detected",
  opportunity_page: "Opportunity page",
  unsupported_ats: "Unsupported ATS",
  unreachable: "Could not read the page",
  no_ats: "No ATS found",
};

const HEALTH_STYLE: Record<string, string> = {
  HEALTHY: "border-emerald-400/30 bg-emerald-400/10 text-ok",
  DEGRADED: "border-amber-400/30 bg-amber-400/10 text-warn",
  FAILING: "border-rose-400/30 bg-rose-400/10 text-rose-300",
  UNKNOWN: "border-line bg-foreground/[0.04] text-muted",
};

const KIND_LABEL: Record<ConnectorKind, string> = {
  PUBLIC_API: "Public API",
  AUTHENTICATED_API: "Needs key",
  PARTNER_FEED: "Partner feed",
  SYNDICATION_FEED: "Feed",
  PLACEHOLDER: "Not implemented",
};

const GROUP_TITLE: Record<string, string> = {
  ats: "Applicant tracking systems",
  platform: "Opportunity platforms",
  discovery: "Discovery",
  restricted: "Restricted platforms",
};

function relative(iso?: string | null): string {
  if (!iso) return "never";
  const ms = Date.now() - Date.parse(iso);
  if (Number.isNaN(ms)) return "unknown";
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function AdminView() {
  const { toast } = useToast();
  const [stats, setStats] = React.useState<Stats | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [syncing, setSyncing] = React.useState<string | null>(null);
  const [discoverUrl, setDiscoverUrl] = React.useState("");
  const [discovery, setDiscovery] = React.useState<DiscoverState>({
    phase: "idle",
  });

  const [reloadToken, setReloadToken] = React.useState(0);

  /** Triggers a refetch. Safe to call from event handlers. */
  const load = React.useCallback(() => {
    setReloadToken((n) => n + 1);
  }, []);

  // Fetching is a subscription to an external system, so the request lives in
  // an effect and the result arrives through its callback — never a
  // synchronous setState in the effect body.
  React.useEffect(() => {
    const controller = new AbortController();

    fetch("/api/admin/stats", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as Stats;
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setStats(data);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        toast(
          "Could not load engine status",
          error instanceof Error ? error.message : String(error),
        );
      });

    return () => controller.abort();
  }, [reloadToken, toast]);

  async function sync(sourceId: string) {
    setSyncing(sourceId);
    try {
      const response = await fetch(`/api/admin/sources/${sourceId}/sync`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limitPerBoard: 25 }),
      });
      const data = await response.json();

      if (!response.ok) {
        toast(
          `${sourceId} cannot run`,
          data.accessRequirement ?? data.error ?? "Unknown error",
        );
        return;
      }

      if (data.queued) {
        toast("Queued", `${sourceId} will run on the worker.`);
      } else {
        const r = data.result;
        toast(
          `${sourceId}: ${r.status}`,
          `fetched ${r.itemsFetched}, created ${r.itemsCreated}, updated ${r.itemsUpdated}, closed ${r.itemsClosed}`,
        );
      }
      load();
    } catch (error) {
      toast("Sync failed", error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(null);
    }
  }

  async function discover() {
    const url = discoverUrl.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setDiscovery({
        phase: "error",
        url,
        message:
          "Enter a full http(s) URL — for example https://boards.greenhouse.io/vercel.",
      });
      return;
    }

    /*
     * The previous result goes before the request does. Leaving it on
     * screen while a new URL is in flight is how the last answer came to
     * read as this one's.
     */
    setDiscovery({ phase: "running", url });

    try {
      const response = await fetch("/api/admin/discover", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ careersUrl: url }),
      });
      const data = await response.json();

      if (!response.ok) {
        setDiscovery({
          phase: "error",
          url,
          message: data.error ?? `The request failed with HTTP ${response.status}.`,
        });
        return;
      }

      setDiscovery({ phase: "done", result: data as DiscoverResult });

      // Only a recorded lead changes the saved list, so only then is the
      // page worth refetching.
      if (data.recorded) load();
    } catch (error) {
      setDiscovery({
        phase: "error",
        url,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader icon={Server} title="Ingestion engine" />
        <div className="grid gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    );
  }

  if (!stats) {
    return (
      <EmptyState
        icon={XCircle}
        title="Engine status unavailable"
        description="The admin API did not respond. Check the server logs."
        action={<Button onClick={load}>Retry</Button>}
      />
    );
  }

  const grouped = ["ats", "platform", "discovery", "restricted"] as const;
  const implemented = stats.sources.filter((s) => s.kind !== "PLACEHOLDER");
  const healthy = implemented.filter((s) => s.health === "HEALTHY").length;
  const failing = implemented.filter(
    (s) => s.health === "FAILING" || s.health === "DEGRADED",
  ).length;

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Server}
        title="Ingestion engine"
        description="Source registry, coverage, sync history and company discovery."
        action={
          <div className="flex gap-2">
            {/* The other half of the console: listings we write ourselves,
                as opposed to the sources that fetch them. */}
            <Button size="sm" asChild>
              <Link href="/admin/jobs">
                <ClipboardList />
                Listings
              </Link>
            </Button>
            <Button variant="secondary" size="sm" onClick={load}>
              <RefreshCw />
              Refresh
            </Button>
          </div>
        }
      />

      {/* Environment banner — states plainly what is and is not wired up. */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-3.5 text-[12.5px]">
        <span className="flex items-center gap-1.5 text-muted">
          <Database className="size-3.5" />
          Store:{" "}
          <span className="font-medium text-foreground">
            {stats.environment.store}
          </span>
        </span>
        <span className="text-muted-2">·</span>
        <span className="text-muted">
          Postgres:{" "}
          <span
            className={cn(
              "font-medium",
              stats.environment.database ? "text-ok" : "text-muted-2",
            )}
          >
            {stats.environment.database ? "configured" : "not configured"}
          </span>
        </span>
        <span className="text-muted-2">·</span>
        <span className="text-muted">
          Queue:{" "}
          <span
            className={cn(
              "font-medium",
              stats.environment.queue ? "text-ok" : "text-muted-2",
            )}
          >
            {stats.environment.queue ? "Redis connected" : "running inline"}
          </span>
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Listings collected"
          value={stats.catalog.total}
          icon={Database}
          delta={`${stats.catalog.byLifecycle.CLOSED ?? 0} closed, ${stats.catalog.byLifecycle.EXPIRED ?? 0} expired`}
        />
        <StatTile
          label="Multi-source listings"
          value={stats.catalog.multiSource}
          icon={CheckCircle2}
          delta="deduplicated across sources"
        />
        <StatTile
          label="Healthy sources"
          value={`${healthy}/${implemented.length}`}
          icon={Server}
          tone={healthy === implemented.length ? "positive" : "neutral"}
          delta={failing > 0 ? `${failing} degraded or failing` : "all green"}
        />
        <StatTile
          label="Stale sources"
          value={stats.staleSourceIds.length}
          icon={AlertTriangle}
          tone={stats.staleSourceIds.length > 0 ? "warning" : "neutral"}
          delta="no success in 24h"
        />
      </div>

      {/* Discovery */}
      <Card>
        <CardTitle icon={Search}>Company discovery</CardTitle>
        <p className="mt-2 text-[13px] text-muted">
          Paste a <strong className="font-medium text-foreground">company careers page</strong>{" "}
          and the detector works out which ATS it runs on, then probes the board
          to confirm it answers. A listing on a third-party platform — a
          HackerEarth challenge, an Unstop competition, a LinkedIn post — is not
          a careers page, and is reported as what it is.
        </p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <Input
            value={discoverUrl}
            onChange={(e) => setDiscoverUrl(e.target.value)}
            placeholder="https://boards.greenhouse.io/vercel"
            className="flex-1"
            onKeyDown={(e) => {
              if (e.key === "Enter") void discover();
            }}
          />
          <Button
            onClick={() => void discover()}
            disabled={discovery.phase === "running"}
          >
            {discovery.phase === "running" ? "Detecting…" : "Detect ATS"}
          </Button>
        </div>

        {/* This request's result, and nothing else. */}
        {discovery.phase === "running" && (
          <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-line bg-foreground/[0.03] p-3.5 text-[12.5px] text-muted">
            <RefreshCw className="size-3.5 shrink-0 animate-spin" />
            <span className="break-all">
              Checking <span className="text-foreground">{discovery.url}</span>…
            </span>
          </div>
        )}

        {discovery.phase === "error" && (
          <div className="mt-4 rounded-xl border border-rose-400/30 bg-rose-400/[0.07] p-3.5">
            <div className="flex items-center gap-2">
              <XCircle className="size-3.5 shrink-0 text-rose-300" />
              <span className="text-[13px] font-medium text-foreground">
                The detection request did not complete
              </span>
            </div>
            <p className="mt-1.5 text-[12.5px] text-muted">{discovery.message}</p>
            {discovery.url && (
              <p className="mt-1.5 break-all text-[11.5px] text-muted-2">
                {discovery.url}
              </p>
            )}
          </div>
        )}

        {discovery.phase === "done" && (
          <div
            className={cn(
              "mt-4 rounded-xl border p-3.5",
              DISCOVER_STYLE[discovery.result.status],
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                {DISCOVER_LABEL[discovery.result.status]}
              </span>
              <span className="text-[13px] font-medium text-foreground">
                {discovery.result.title}
              </span>
            </div>

            <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
              {discovery.result.message}
            </p>

            {/* A detected board, with everything the probe actually saw. */}
            {discovery.result.detection && (
              <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-[12.5px] sm:grid-cols-2">
                <div className="flex gap-2">
                  <dt className="text-muted-2">ATS</dt>
                  <dd className="font-medium text-foreground">
                    {discovery.result.detection.sourceId}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-muted-2">Board</dt>
                  <dd className="break-all font-medium text-foreground">
                    {discovery.result.detection.boardIdentifier}
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-muted-2">Confidence</dt>
                  <dd className="font-medium text-foreground">
                    {(discovery.result.detection.confidence * 100).toFixed(0)}%
                  </dd>
                </div>
                <div className="flex gap-2">
                  <dt className="text-muted-2">Probe</dt>
                  <dd
                    className={cn(
                      "font-medium",
                      discovery.result.detection.verified
                        ? "text-ok"
                        : "text-warn",
                    )}
                  >
                    {discovery.result.detection.verified === undefined
                      ? "not probed"
                      : discovery.result.detection.verified
                        ? `answered, ${discovery.result.detection.jobCount ?? 0} posting(s)`
                        : "did not answer"}
                  </dd>
                </div>
                <div className="flex gap-2 sm:col-span-2">
                  <dt className="shrink-0 text-muted-2">Evidence</dt>
                  <dd className="break-all text-muted">
                    {discovery.result.detection.evidence}
                  </dd>
                </div>
              </dl>
            )}

            {/* A third-party platform, described from the source registry. */}
            {discovery.result.platform && (
              <dl className="mt-3 space-y-1.5 text-[12.5px]">
                <div className="flex gap-2">
                  <dt className="shrink-0 text-muted-2">Platform</dt>
                  <dd className="font-medium text-foreground">
                    {discovery.result.platform.label}
                    <span className="ml-1.5 font-normal text-muted-2">
                      {discovery.result.platform.integrated
                        ? "· integrated source"
                        : `· not integrated${
                            discovery.result.platform.blockerStatus
                              ? ` (${discovery.result.platform.blockerStatus})`
                              : ""
                          }`}
                    </span>
                  </dd>
                </div>
                {discovery.result.platform.reference && (
                  <div className="flex gap-2">
                    <dt className="shrink-0 text-muted-2">Opportunity</dt>
                    <dd className="break-all text-muted">
                      {discovery.result.platform.reference}
                      <span className="ml-1.5 text-muted-2">
                        · read from the URL path, not verified against the page
                      </span>
                    </dd>
                  </div>
                )}
                {discovery.result.platform.accessRequirement && (
                  <div className="flex gap-2">
                    <dt className="shrink-0 text-muted-2">Access</dt>
                    <dd className="text-muted">
                      {discovery.result.platform.accessRequirement}
                    </dd>
                  </div>
                )}
              </dl>
            )}

            <p className="mt-3 break-all text-[11.5px] text-muted-2">
              {discovery.result.requestedUrl} · {relative(discovery.result.checkedAt)} ·{" "}
              {discovery.result.recorded
                ? "saved as a lead below"
                : "nothing was saved, registered or enabled"}
            </p>
          </div>
        )}

        {stats.discovered.length > 0 && (
          <div className="mt-5 space-y-2">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-muted-2">
              Saved leads · every verified board found so far
            </p>
            {stats.discovered.map((d) => (
              <div
                key={d.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-foreground/[0.02] p-2.5 text-[12.5px]"
              >
                <Building2 className="size-3.5 shrink-0 text-muted-2" />
                <span className="font-medium text-foreground">{d.name}</span>
                <span className="rounded border border-line px-1.5 text-[11px] text-muted">
                  {d.detectedAts ?? "unknown"}
                </span>
                <span className="text-muted-2">
                  {(d.confidence * 100).toFixed(0)}% · via {d.discoveredVia}
                </span>
                {d.promotedAt && (
                  <span className="ml-auto text-[11px] text-ok">registered</span>
                )}
              </div>
            ))}
          </div>
        )}

        {stats.discovered.length === 0 && (
          <p className="mt-5 text-[12.5px] text-muted-2">
            No leads saved yet. A board is saved here only once it has been
            detected and confirmed to answer.
          </p>
        )}
      </Card>

      {/* Sources */}
      {grouped.map((group) => {
        const rows = stats.sources.filter((s) => s.meta?.group === group);
        if (rows.length === 0) return null;

        return (
          <Card key={group}>
            <CardTitle icon={group === "restricted" ? Lock : Server}>
              {GROUP_TITLE[group]}
            </CardTitle>

            <div className="mt-4 space-y-2">
              {rows.map((source) => {
                const placeholder = source.kind === "PLACEHOLDER";
                const jobCount = stats.catalog.bySource[source.id] ?? 0;

                return (
                  <div
                    key={source.id}
                    className="rounded-xl border border-line bg-foreground/[0.02] p-3.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold text-foreground">
                        {source.label}
                      </span>

                      <span className="rounded border border-line px-1.5 py-0.5 text-[11px] text-muted">
                        {KIND_LABEL[source.kind as ConnectorKind] ?? source.kind}
                      </span>

                      {!placeholder && (
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-[11px] font-medium",
                            HEALTH_STYLE[source.health] ?? HEALTH_STYLE.UNKNOWN,
                          )}
                        >
                          {source.health.toLowerCase()}
                        </span>
                      )}

                      {!placeholder && (
                        <span className="text-[12px] text-muted-2">
                          {source.boards.length} board
                          {source.boards.length === 1 ? "" : "s"} · {jobCount}{" "}
                          listing{jobCount === 1 ? "" : "s"} · last ok{" "}
                          {relative(source.lastSuccessfulSyncAt)}
                        </span>
                      )}

                      {!placeholder && (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="ml-auto"
                          disabled={syncing === source.id}
                          onClick={() => void sync(source.id)}
                        >
                          <Play />
                          {syncing === source.id ? "Running…" : "Sync now"}
                        </Button>
                      )}
                    </div>

                    {placeholder && source.accessRequirement && (
                      <p className="mt-2 flex items-start gap-2 text-[12px] leading-relaxed text-muted">
                        <Lock className="mt-0.5 size-3.5 shrink-0 text-muted-2" />
                        {source.accessRequirement}
                      </p>
                    )}

                    {source.lastError && (
                      <p className="mt-2 rounded-lg border border-rose-500/20 bg-rose-500/5 p-2 text-[11.5px] text-rose-300">
                        {source.lastError}
                      </p>
                    )}

                    {source.boards.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {source.boards.map((board) => (
                          <span
                            key={board.id}
                            className={cn(
                              "rounded border px-2 py-0.5 text-[11px]",
                              board.enabled
                                ? "border-line text-muted"
                                : "border-rose-500/30 text-rose-300 line-through",
                            )}
                            title={board.lastError ?? undefined}
                          >
                            {board.boardIdentifier} ({board.lastJobCount})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </Card>
        );
      })}

      {/* Runs */}
      <Card>
        <CardTitle icon={RefreshCw}>Recent sync runs</CardTitle>

        {stats.runs.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-line px-3 py-8 text-center text-[13px] text-muted-2">
            No syncs yet. Hit “Sync now” on a source above.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-line text-[11px] uppercase tracking-[0.1em] text-muted-2">
                  <th className="py-2 font-medium">Source</th>
                  <th className="py-2 font-medium">Status</th>
                  <th className="py-2 text-right font-medium">Fetched</th>
                  <th className="py-2 text-right font-medium">New</th>
                  <th className="py-2 text-right font-medium">Updated</th>
                  <th className="py-2 text-right font-medium">Closed</th>
                  <th className="py-2 text-right font-medium">Rejected</th>
                  <th className="py-2 text-right font-medium">Merged</th>
                  <th className="py-2 text-right font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {stats.runs.map((run) => (
                  <tr key={run.id} className="border-b border-line last:border-0">
                    <td className="py-2 text-foreground">{run.sourceId}</td>
                    <td className="py-2">
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[11px] font-medium",
                          run.status === "SUCCESS" && "bg-emerald-400/10 text-ok",
                          run.status === "PARTIAL" && "bg-amber-400/10 text-warn",
                          run.status === "FAILED" && "bg-rose-400/10 text-rose-300",
                          run.status === "RUNNING" && "bg-foreground/[0.06] text-muted",
                        )}
                      >
                        {run.status.toLowerCase()}
                      </span>
                    </td>
                    <td className="py-2 text-right text-muted">{run.itemsFetched}</td>
                    <td className="py-2 text-right text-muted">{run.itemsCreated}</td>
                    <td className="py-2 text-right text-muted">{run.itemsUpdated}</td>
                    <td className="py-2 text-right text-muted">{run.itemsClosed}</td>
                    <td className="py-2 text-right text-muted">{run.itemsRejected}</td>
                    <td className="py-2 text-right text-muted">
                      {run.duplicatesMerged}
                    </td>
                    <td className="py-2 text-right text-muted-2">
                      {relative(run.startedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
