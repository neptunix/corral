import type { EnrichedTask, GlobalState } from "@shared/board-schema";
import type { RecapSource, RecapStatus, RegistryStatus, StatuslineData } from "@shared/schema";

export interface SessionLiveProps {
  readonly workspace: string;
  readonly recap: string | null;
  readonly recapStatus: RecapStatus | null;
  readonly recapSource: RecapSource | null;
  readonly statusline: StatuslineData | null;
  readonly claudeName: string | null;
  readonly status: string;
  readonly claudeStatus: string | null;
  readonly waitingFor: string | null;
  readonly remoteControl: boolean | null;
  readonly registryStatus: RegistryStatus | null;
}

const UNKNOWN: SessionLiveProps = {
  workspace: "", recap: null, recapStatus: null, recapSource: null, statusline: null, claudeName: null,
  status: "unknown", claudeStatus: null, waitingFor: null, remoteControl: null, registryStatus: null,
};

function pick(row: Omit<SessionLiveProps, "workspace">, workspace: string): SessionLiveProps {
  return {
    // "?" is herdr's unknown-label sentinel.
    workspace: workspace === "?" ? "" : workspace,
    recap: row.recap, recapStatus: row.recapStatus, recapSource: row.recapSource, statusline: row.statusline,
    claudeName: row.claudeName, status: row.status, claudeStatus: row.claudeStatus, waitingFor: row.waitingFor,
    remoteControl: row.remoteControl, registryStatus: row.registryStatus,
  };
}

/** The SessionModal header fields for one pane, from board links first, then unassigned rows. */
export function sessionLive(
  env: string, paneId: string, tasks: readonly EnrichedTask[], global: GlobalState | null,
): SessionLiveProps {
  for (const task of tasks) {
    for (const link of task.sessions) {
      if (link.env === env && link.paneId === paneId && link.live !== null) return pick(link.live, link.workspaceLabel);
    }
  }
  const row = global?.unassigned.find((s) => s.env === env && s.paneId === paneId);
  return row === undefined ? UNKNOWN : pick(row, row.workspace);
}
