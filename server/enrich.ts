import type { EnrichedTask, Task } from "@shared/board-schema.ts";

import { displacingName } from "./link-name.ts";
import { type LiveIndex, resolveLiveRow } from "./live-resolve.ts";

// `log` is destructured OUT, never the other fields listed in: frames go out on every poll tick.
export function enrichTask({ log, ...task }: Task, index: LiveIndex): EnrichedTask {
  return {
    ...task,
    logCount: log.length,
    noteCount: log.filter((e) => e.kind === "note").length,
    lastLogAtMs: log.at(-1)?.atMs ?? null,
    sessions: task.sessions.map((link) => {
      // paneId is NOT unique within a task after a same-pane `/new`; key on sessionId too.
      const live = resolveLiveRow(link, index);
      const paneId = live?.paneId ?? link.paneId;
      // Tested for empty so a degenerate name falls through to the tab label, never renders "".
      const claudeName = live === undefined ? "" : displacingName(live);
      return {
        ...link,
        paneId,
        // Live labels win; the stored ones are bind-time snapshots, used only when live is unknown.
        tabLabel: live !== undefined && live.tab !== "" && live.tab !== "?" ? live.tab : link.tabLabel,
        workspaceLabel: live !== undefined && live.workspace !== "" && live.workspace !== "?" ? live.workspace : link.workspaceLabel,
        name: claudeName !== "" ? claudeName
          : live !== undefined && live.tab !== "" && live.tab !== "?" ? live.tab
          : link.name !== "" ? link.name : paneId,
        live: live !== undefined
          ? { status: live.status, model: live.statusline?.model ?? null,
              ctxPct: live.statusline?.ctx.pct !== null && live.statusline?.ctx.pct !== undefined
                ? String(live.statusline.ctx.pct) : null,
              detached: false, recap: live.recap, recapAt: live.recapAt,
              recapStatus: live.recapStatus, recapSource: live.recapSource, statusline: live.statusline,
              claudeStatus: live.claudeStatus, claudeName: live.claudeName, waitingFor: live.waitingFor,
              remoteControl: live.remoteControl, registryStatus: live.registryStatus }
          : { status: "unknown", model: null, ctxPct: null, detached: true,
              recap: null, recapAt: null, recapStatus: null, recapSource: null, statusline: null,
              claudeStatus: null, claudeName: null, waitingFor: null, remoteControl: null, registryStatus: null },
      };
    }),
  };
}
