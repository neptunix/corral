import type { EnrichedSessionLink } from "@shared/board-schema";
import type { StatuslineData } from "@shared/schema";
import type { SessionStateFields } from "@shared/session-state";

import type { PhoneData } from "./use-phone-data";
import type { OpenSession } from "./use-phone-nav";
import { linkOnPane } from "../lib/session-live";
import { isLiveLink } from "../lib/session-state";

interface TerminalSession {
  /** Null unless the server has confirmed it since the stream was last switched and the phone woke. */
  readonly state: (SessionStateFields & { readonly statusline: StatuslineData | null }) | null;
  /** The card's live link to this pane. */
  readonly link: (EnrichedSessionLink & { readonly live: NonNullable<EnrichedSessionLink["live"]> }) | null;
  readonly sessionId: string | null;
}

/** What is known now about the open session. */
export function terminalSession(session: OpenSession, data: PhoneData): TerminalSession {
  const { env, paneId, boardId, taskId } = session;
  const here = (s: { readonly env: string; readonly paneId: string }): boolean => s.env === env && s.paneId === paneId;
  if (boardId === null || taskId === null) {
    const row = data.global?.unassigned.find(here);
    return { state: data.globalFresh ? row ?? null : null, link: null, sessionId: row?.sessionId ?? session.sessionId };
  }
  const { fresh, tasks } = data.boardTasks(boardId);
  const found = linkOnPane(tasks.find((t) => t.id === taskId)?.sessions ?? [], env, paneId, session.sessionId);
  const link = found !== undefined && isLiveLink(found) ? found : null;
  return {
    state: fresh ? link?.live ?? null : null,
    link,
    sessionId: found?.sessionId ?? session.sessionId,
  };
}
