import type { EnrichedTask } from "@shared/board-schema";
import type { RecapSource, RecapStatus, RegistryStatus, SessionRow, StatuslineData } from "@shared/schema";

export interface LiveEntry {
  readonly recap: string | null;
  readonly recapStatus: RecapStatus | null;
  readonly recapSource: RecapSource | null;
  readonly statusline: StatuslineData | null;
  readonly workspace: string;
  readonly status: string;
  readonly claudeStatus: string | null;
  readonly claudeName: string | null;
  readonly waitingFor: string | null;
  readonly remoteControl: boolean | null;
  readonly registryStatus: RegistryStatus | null;
  readonly sessionId: string | null;
}

// "?" is herdr's unknown-label sentinel.
const clean = (w: string): string => (w === "?" ? "" : w);

/** Covers unassigned rows and every task's enriched link; the `live` null check is there because the schema permits it. */
export function buildLiveByKey(
  unassigned: readonly SessionRow[],
  tasks: readonly EnrichedTask[],
): Map<string, LiveEntry> {
  const m = new Map<string, LiveEntry>();
  for (const s of unassigned) m.set(`${s.env}:${s.paneId}`, {
    recap: s.recap, recapStatus: s.recapStatus, recapSource: s.recapSource,
    statusline: s.statusline, workspace: clean(s.workspace),
    status: s.status, claudeStatus: s.claudeStatus, claudeName: s.claudeName, waitingFor: s.waitingFor,
    remoteControl: s.remoteControl, registryStatus: s.registryStatus, sessionId: s.sessionId,
  });
  for (const t of tasks) for (const link of t.sessions) {
    if (link.live !== null) m.set(`${link.env}:${link.paneId}`, {
      recap: link.live.recap, recapStatus: link.live.recapStatus, recapSource: link.live.recapSource,
      statusline: link.live.statusline, workspace: clean(link.workspaceLabel),
      status: link.live.status, claudeStatus: link.live.claudeStatus, claudeName: link.live.claudeName,
      waitingFor: link.live.waitingFor, remoteControl: link.live.remoteControl,
      registryStatus: link.live.registryStatus, sessionId: link.sessionId,
    });
  }
  return m;
}
