import type { EnrichedTask, GlobalState, LiveSessionData } from "@shared/board-schema";
import type { RecapSource, RecapStatus, RegistryStatus, StatuslineData } from "@shared/schema";

import { isLiveLink, sessionLinkKey } from "./session-state";

// Counted once per link key, as a card renders them.
export function liveSessionsIn(tasks: readonly EnrichedTask[]): LiveSessionData[] {
  const seen = new Set<string>();
  return tasks.flatMap((t) => t.sessions).filter(isLiveLink).flatMap((s) => {
    const key = sessionLinkKey(s);
    if (seen.has(key)) return [];
    seen.add(key);
    return [s.live];
  });
}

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

/** The SessionModal header fields: a card's session from its link, a loose one from the unassigned rows. */
export function sessionLive(
  session: { readonly env: string; readonly paneId: string; readonly taskId: string | null },
  tasks: readonly EnrichedTask[],
  global: GlobalState | null,
): SessionLiveProps {
  const { env, paneId, taskId } = session;
  if (taskId === null) {
    const row = global?.unassigned.find((s) => s.env === env && s.paneId === paneId);
    return row === undefined ? UNKNOWN : pick(row, row.workspace);
  }
  const link = tasks.find((t) => t.id === taskId)?.sessions.find((s) => s.env === env && s.paneId === paneId);
  const live = link?.live ?? null;
  return link === undefined || live === null ? UNKNOWN : pick(live, link.workspaceLabel);
}
