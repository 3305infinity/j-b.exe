import { SOURCE_CATALOG, type SourceMeta } from "@/lib/sources/catalog";
import {
  ConnectorNotImplementedError,
  type ConnectorResult,
  type JobConnector,
} from "@/server/ingestion/types";

/**
 * A source with no compliant automated access today.
 *
 * These exist so the registry, admin dashboard and scheduler all know the
 * source *exists* and exactly what is missing — rather than the source
 * silently not being there. They throw rather than returning an empty array,
 * because an empty result would look like "this ran and found nothing", which
 * would quietly mark jobs as closed.
 *
 * Enabling one without implementing `fetchJobs` is therefore a loud failure,
 * which is the intended behaviour.
 */
export function createPlaceholderConnector(meta: SourceMeta): JobConnector {
  return {
    meta,

    validateBoard() {
      return {
        ok: false,
        reason: meta.accessRequirement ?? "Connector not implemented.",
      };
    },

    async fetchJobs(): Promise<ConnectorResult> {
      throw new ConnectorNotImplementedError(
        meta.id,
        meta.accessRequirement ?? "No access path documented.",
      );
    },
  };
}

export const placeholderConnectors: JobConnector[] = SOURCE_CATALOG.filter(
  (meta) => meta.kind === "PLACEHOLDER",
).map(createPlaceholderConnector);
