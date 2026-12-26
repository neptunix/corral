import type { SessionRow } from "@shared/schema";

export interface LiveIndex {
  readonly liveMap: Map<string, SessionRow>;
  readonly bySession: Map<string, SessionRow>;
}

export function buildLiveIndex(sessions: readonly SessionRow[]): LiveIndex {
  const liveMap = new Map<string, SessionRow>();
  const bySession = new Map<string, SessionRow>();
  for (const s of sessions) {
    liveMap.set(`${s.env}:${s.paneId}`, s);
    // Index by the stable Claude UUID so a stale-paneId link can resolve to its current pane.
    if (s.sessionId !== null && s.sessionId !== "") bySession.set(`${s.env}:${s.sessionId}`, s);
  }
  return { liveMap, bySession };
}

// The one liveness rule (enrichTask and the reaper): sessionId beats paneId, which a herdr restart reassigns.
export function resolveLiveRow(
  link: { readonly env: string; readonly paneId: string; readonly sessionId: string | null },
  index: LiveIndex,
): SessionRow | undefined {
  const byPane = index.liveMap.get(`${link.env}:${link.paneId}`);
  if (link.sessionId !== null && link.sessionId !== "" && byPane?.sessionId !== link.sessionId) {
    return index.bySession.get(`${link.env}:${link.sessionId}`);
  }
  return byPane;
}
