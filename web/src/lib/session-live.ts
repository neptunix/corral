import type { EnrichedTask, LiveSessionData } from "@shared/board-schema";

import { isLiveLink, uniqueLinks } from "./session-state";

// Counted once per session, as a card renders them.
export function liveSessionsIn(tasks: readonly EnrichedTask[]): LiveSessionData[] {
  return uniqueLinks(tasks.flatMap((t) => t.sessions).filter(isLiveLink)).map((s) => s.live);
}
