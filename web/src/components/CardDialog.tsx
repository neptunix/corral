import type { BoardFrame, BoardState, EnrichedTask, SessionLink, SpawnPreset } from "@shared/board-schema";
import type { JSX, ReactNode } from "react";
import { useCallback, useRef, useState } from "react";

import { ClosedMoveQuestion } from "./ClosedMoveQuestion";
import type { Tab } from "./TaskEditModal";
import { TaskEditModal } from "./TaskEditModal";
import { api } from "../lib/api";
import type { OptimisticState } from "../lib/optimistic";
import { useCardActions } from "../lib/use-card-actions";

interface Props {
  readonly task: EnrichedTask;
  readonly board: BoardFrame;
  readonly tasks: readonly EnrichedTask[];
  readonly boards: readonly BoardFrame[];
  readonly envs: BoardState["envs"];
  readonly onChanged: () => void;
  readonly onMarkOptimistic: (key: string, state: OptimisticState) => void;
  readonly onClearOptimistic: (key: string) => void;
  // `keepCard`: the card still has a question to answer.
  readonly onOpenSession: (env: string, paneId: string, awaitAgent?: boolean, title?: string, keepCard?: boolean) => void;
  // The spawn reply, before `onOpenSession` for it.
  readonly onSpawned?: (link: SessionLink) => void;
  // Fires only once nothing in the dialog is left to answer.
  readonly onClose: () => void;
  readonly initialTab?: Tab | undefined;
  readonly extraPreset?: SpawnPreset | null | undefined;
  readonly fullScreen?: boolean;
  readonly header?: ReactNode;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly onBusyChange?: (busy: boolean) => void;
}

/** A card's editor plus the question a move into a closed column raises. Key it by task id. */
export function CardDialog({
  task, board, tasks, boards, envs, onChanged, onMarkOptimistic, onClearOptimistic, onOpenSession,
  onSpawned, onClose, initialTab, extraPreset, fullScreen = false, header, onDirtyChange, onBusyChange,
}: Props): JSX.Element {
  const actions = useCardActions({ board, tasks, onChanged, onMarkOptimistic, onClearOptimistic });
  // Edits are measured against the card as opened, not as the board has it now.
  const [opened] = useState(task);
  const [editorClosed, setEditorClosed] = useState(false);
  // The question answers after awaits, through a callback from an earlier render.
  const editorClosedRef = useRef(false);
  const [movedTo, setMovedTo] = useState<string | null>(null);

  const busyRef = useRef({ editor: false, question: false });
  const reportBusy = useCallback((from: "editor" | "question", busy: boolean): void => {
    busyRef.current[from] = busy;
    onBusyChange?.(busyRef.current.editor || busyRef.current.question);
  }, [onBusyChange]);
  const editorBusy = useCallback((busy: boolean) => { reportBusy("editor", busy); }, [reportBusy]);
  const questionBusy = useCallback((busy: boolean) => { reportBusy("question", busy); }, [reportBusy]);

  return (
    <>
      {!editorClosed && (
        <TaskEditModal
          // The live card, so the Log tab sees the frame's counters move.
          task={tasks.find((t) => t.id === opened.id) ?? opened}
          board={board}
          envs={Object.entries(envs).map(([id, e]) => ({ id, label: e.label ?? id, reachable: e.reachable }))}
          // Reset, so a second move to the same column is news again.
          onSave={(patch, before) => { setMovedTo(null); return actions.save(before ?? opened, patch); }}
          onDelete={() => actions.remove(opened)}
          onSpawn={async (body) => {
            const link = await api.tasks.spawn(board.id, opened.id, body);
            onSpawned?.(link);
            onChanged();
            return link;
          }}
          onOpenSession={(env, paneId, awaitAgent, title) => {
            onOpenSession(env, paneId, awaitAgent, title, actions.hasPendingMove());
          }}
          boards={boards}
          onMove={async (toBoardId) => {
            await api.tasks.move(board.id, opened.id, toBoardId);
            onChanged();
          }}
          onClose={() => {
            if (!actions.hasPendingMove()) { onClose(); return; }
            editorClosedRef.current = true;
            setEditorClosed(true);
          }}
          isStatusHeld={actions.hasPendingMove}
          movedTo={movedTo}
          initialTab={initialTab}
          extraPreset={extraPreset}
          fullScreen={fullScreen}
          header={header}
          {...(onDirtyChange === undefined ? {} : { onDirtyChange })}
          onBusyChange={editorBusy}
        />
      )}
      <ClosedMoveQuestion
        actions={actions}
        touch={fullScreen}
        onBusyChange={questionBusy}
        onMoved={setMovedTo}
        onDismissed={() => { if (editorClosedRef.current) onClose(); }}
      />
    </>
  );
}
