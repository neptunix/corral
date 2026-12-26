import type { BoardFrame, EnrichedTask, SessionLink } from "@shared/board-schema";
import { closedColumnIds } from "@shared/board-schema";
import { useRef, useState } from "react";

import { ApiError, api } from "./api";
import { overrideKey, type OptimisticState } from "./optimistic";
import { isLiveLink, sessionStateLabel, sessionStateTone } from "./session-state";
import type { CardSessionOffer } from "../components/CloseCardSessionsModal";

export type TaskPatch = Partial<Pick<EnrichedTask, "title" | "description" | "status" | "priority">>;

/** A move into a closed column, held unwritten until the operator answers for the sessions on it. */
export interface ClosedMove {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly status: string;
  readonly columnLabel: string;
  readonly sessions: readonly CardSessionOffer[];
}

interface Args {
  readonly board: BoardFrame;
  readonly tasks: readonly EnrichedTask[];
  readonly onChanged: () => void;
  readonly onMarkOptimistic: (key: string, state: OptimisticState) => void;
  readonly onClearOptimistic: (key: string) => void;
}

/** Rejects on a refusal; a pane already gone counts as closed. */
export async function closeCardSession(
  boardId: string, taskId: string, env: string, paneId: string, sessionId: string | null,
): Promise<void> {
  try {
    await api.tasks.close(boardId, taskId, env, paneId, sessionId);
  } catch (err) {
    // Liveness here is up to one poll old.
    if (!(err instanceof ApiError && err.code === "no_live_pane")) throw err instanceof Error ? err : new Error(String(err));
  }
}

export interface CardActions {
  readonly save: (task: EnrichedTask, patch: TaskPatch) => Promise<void>;
  readonly remove: (task: EnrichedTask) => Promise<void>;
  readonly closeSession: (taskId: string, env: string, paneId: string, sessionId: string | null) => Promise<void>;
  readonly resumeSession: (taskId: string, env: string, paneId: string, sessionId: string | null) => Promise<SessionLink>;
  readonly pendingMove: ClosedMove | null;
  // Null when the move needs no question and can just be written.
  readonly moveNeedingConfirmation: (taskId: string, newStatus: string) => ClosedMove | null;
  readonly setPendingMove: (move: ClosedMove | null) => void;
  // Current before the next render, for a caller deciding right after `save` resolves.
  readonly hasPendingMove: () => boolean;
  readonly confirmMove: () => Promise<void>;
  readonly dismissMove: () => void;
}

function changesTask(task: EnrichedTask, patch: TaskPatch): boolean {
  return (patch.title !== undefined && patch.title !== task.title)
    || (patch.description !== undefined && patch.description !== task.description)
    || (patch.status !== undefined && patch.status !== task.status)
    || (patch.priority !== undefined && patch.priority !== task.priority);
}

export function useCardActions({ board, tasks, onChanged, onMarkOptimistic, onClearOptimistic }: Args): CardActions {
  const [pendingMove, setMove] = useState<ClosedMove | null>(null);
  const pendingRef = useRef<ClosedMove | null>(null);

  function setPendingMove(move: ClosedMove | null): void {
    pendingRef.current = move;
    setMove(move);
  }

  function moveNeedingConfirmation(taskId: string, newStatus: string): ClosedMove | null {
    if (!closedColumnIds(board.columns).has(newStatus)) return null;
    const task = tasks.find((t) => t.id === taskId);
    if (task === undefined) return null;
    const live = task.sessions.filter(isLiveLink);
    if (live.length === 0) return null;
    return {
      taskId,
      taskTitle: task.title,
      status: newStatus,
      // Snapshotted: a later board refresh must not rewrite the question under the operator.
      columnLabel: board.columns.find((c) => c.id === newStatus)?.label ?? newStatus,
      sessions: live.map((s) => ({
        env: s.env, paneId: s.paneId, sessionId: s.sessionId, name: s.name,
        tone: sessionStateTone(s.live), label: sessionStateLabel(s.live),
      })),
    };
  }

  // `task` is the card as last written; rejects on a server refusal.
  async function save(task: EnrichedTask, patch: TaskPatch): Promise<void> {
    // Only a changed status asks.
    const pending = patch.status !== undefined && patch.status !== task.status
      ? moveNeedingConfirmation(task.id, patch.status)
      : null;
    // The other edits are saved now; a move-only patch writes nothing, or cancel would still bump `updatedAt`.
    const immediate = pending === null ? patch : { ...patch, status: task.status };
    if (pending !== null && !changesTask(task, immediate)) { setPendingMove(pending); return; }
    await api.tasks.update(board.id, task.id, immediate);
    onChanged();
    if (pending !== null) setPendingMove(pending);
  }

  async function remove(task: EnrichedTask): Promise<void> {
    await api.tasks.delete(board.id, task.id);
    onChanged();
  }

  // Id-first, so a resume that rebinds the pane keeps its override.
  function sessionKey(taskId: string, env: string, paneId: string, sessionId: string | null): string | null {
    const link = tasks.find((t) => t.id === taskId)?.sessions.find((s) =>
      sessionId !== null && sessionId !== "" ? s.sessionId === sessionId : (s.env === env && s.paneId === paneId));
    return link === undefined ? null : overrideKey(link);
  }

  async function closeSession(taskId: string, env: string, paneId: string, sessionId: string | null): Promise<void> {
    const key = sessionKey(taskId, env, paneId, sessionId);
    if (key !== null) onMarkOptimistic(key, "closing");
    try {
      await closeCardSession(board.id, taskId, env, paneId, sessionId);
    } catch (err) {
      if (key !== null) onClearOptimistic(key);
      throw err;
    }
    onChanged();
  }

  async function resumeSession(taskId: string, env: string, paneId: string, sessionId: string | null): Promise<SessionLink> {
    const key = sessionKey(taskId, env, paneId, sessionId);
    if (key !== null) onMarkOptimistic(key, "resuming");
    try {
      const link = await api.tasks.resume(board.id, taskId, env, paneId, sessionId);
      onChanged();
      return link;
    } catch (err) {
      if (key !== null) onClearOptimistic(key);
      throw err;
    }
  }

  async function confirmMove(): Promise<void> {
    if (pendingMove === null) return;
    await api.tasks.update(board.id, pendingMove.taskId, { status: pendingMove.status });
    onChanged();
  }

  return {
    save, remove, closeSession, resumeSession, pendingMove, moveNeedingConfirmation, setPendingMove, confirmMove,
    hasPendingMove: () => pendingRef.current !== null,
    dismissMove: () => { setPendingMove(null); },
  };
}
