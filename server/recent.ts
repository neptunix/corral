import type { Board, RecentCard, Task } from "@shared/board-schema.ts";
import type { AttentionMap, EnvState, SessionRow } from "@shared/schema.ts";
import { isWaiting, sessionStateTone } from "@shared/session-state.ts";

import { enrichTask } from "./enrich.ts";
import { type LiveIndex, resolveLiveRow } from "./live-resolve.ts";

export const RECENT_LIMIT = 30;

const paneKey = (row: SessionRow): string => `${row.env}:${row.paneId}`;

const liveRows = (task: Task, index: LiveIndex): SessionRow[] =>
  task.sessions.flatMap((link) => resolveLiveRow(link, index) ?? []);

export function countWaiting(boards: readonly Board[], index: LiveIndex): Record<string, number> {
  return Object.fromEntries(boards.map((board) => {
    const waiting = board.tasks.flatMap((task) => liveRows(task, index)).filter(isWaiting);
    return [board.id, new Set(waiting.map(paneKey)).size];
  }));
}

export function buildRecent(a: {
  boards: readonly Board[];
  index: LiveIndex;
  attention: AttentionMap;
  registryAt: ReadonlyMap<string, number>;
  envs: Record<string, EnvState>;
}): { cards: RecentCard[]; waitingByBoard: Record<string, number> } {
  const entries = a.boards.flatMap((board) => board.tasks
    .filter((task) => task.sessions.length > 0)
    .map((task) => {
      const rows = liveRows(task, a.index);
      const activityAtMs = Math.max(
        task.updatedAt * 1000,
        task.log.at(-1)?.atMs ?? 0,
        ...rows.map((r) => a.registryAt.get(paneKey(r)) ?? 0),
        ...rows.map((r) => a.attention[paneKey(r)]?.since ?? 0),
      );
      // Rows of an unreachable env are the last ones listed, so "working" there is stale.
      const working = rows.some((r) => a.envs[r.env]?.reachable === true && sessionStateTone(r) === "working");
      return { board, task, activityAtMs, working, waiting: rows.some(isWaiting) };
    }));
  entries.sort((x, y) => Number(y.working) - Number(x.working)
    || y.activityAtMs - x.activityAtMs
    || x.task.id.localeCompare(y.task.id));
  return {
    cards: entries
      .filter((e, i) => i < RECENT_LIMIT || e.waiting)
      .map((e) => ({ boardId: e.board.id, boardLabel: e.board.label, task: enrichTask(e.task, a.index), activityAtMs: e.activityAtMs })),
    waitingByBoard: countWaiting(a.boards, a.index),
  };
}
