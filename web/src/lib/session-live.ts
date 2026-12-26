import type { EnrichedSessionLink, EnrichedTask, LiveSessionData } from "@shared/board-schema";

import { isLiveLink, uniqueLinks } from "./session-state";

// Counted once per session, as a card renders them.
export function liveSessionsIn(tasks: readonly EnrichedTask[]): LiveSessionData[] {
  return uniqueLinks(tasks.flatMap((t) => t.sessions).filter(isLiveLink)).map((s) => s.live);
}

/** A pane can carry several links of one card (`/new`): the running one, else the asked session's. */
export function linkOnPane(
  links: readonly EnrichedSessionLink[], env: string, paneId: string, sessionId: string | null,
): EnrichedSessionLink | undefined {
  const here = links.filter((s) => s.env === env && s.paneId === paneId);
  return here.find(isLiveLink) ?? here.find((s) => s.sessionId === sessionId);
}
