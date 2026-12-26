import {
  DndContext,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  type DragEndEvent,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { useDroppable } from "@dnd-kit/core";
import type { BoardFrame as BoardType, BoardState, EnrichedTask, LiveSessionData, SpawnPreset } from "@shared/board-schema";
import { defaultColumnId } from "@shared/board-schema";
import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { z } from "zod";

import { CardDialog } from "./CardDialog";
import { ClosedMoveQuestion } from "./ClosedMoveQuestion";
import { TaskCard } from "./TaskCard";
import type { Tab } from "./TaskEditModal";
import { api } from "../lib/api";
import type { OptimisticState } from "../lib/optimistic";
import { TONE_DOT, TONE_TEXT, isLiveLink, sessionLinkKey, sessionStateLabel, sessionStateTone, worstTone } from "../lib/session-state";
import { useCardActions } from "../lib/use-card-actions";

// Zod schemas for drag data (data.current is Record<string, any>). Only task/column drags remain —
// session drag-to-attach (the old MiniPool) was removed; sessions attach via "Create task" now.
const TaskDragDataSchema = z.object({
  type: z.literal("task"),
  taskId: z.string(),
});

const ColumnDropDataSchema = z.object({
  type: z.literal("column"),
  columnId: z.string(),
});

/**
 * The live sessions a column is holding — a detached link has ended and is not one of them, and two
 * links resolving to one session count once, as the card itself renders them.
 */
function liveSessionsIn(tasks: readonly EnrichedTask[]): LiveSessionData[] {
  const seen = new Set<string>();
  return tasks.flatMap((t) => t.sessions).filter(isLiveLink).flatMap((s) => {
    const key = sessionLinkKey(s);
    if (seen.has(key)) return [];
    seen.add(key);
    return [s.live];
  });
}

/**
 * How many sessions are alive inside a column, and how urgent the most urgent of them is.
 *
 * A `closed` column starts collapsed on every load, so without this a live session on a card in it
 * disappears from the board entirely while it goes on burning tokens. Renders NOTHING at zero: every
 * board has columns that hold no session, and a row of "0"s is noise that makes the counts that do
 * matter harder to find.
 */
function LiveSessionCount({ columnId, tasks }: { readonly columnId: string; readonly tasks: readonly EnrichedTask[] }): JSX.Element | null {
  const live = liveSessionsIn(tasks);
  if (live.length === 0) return null;
  const tones = live.map(sessionStateTone);
  const tone = worstTone(tones);
  // The label of the session the tone speaks for, so the colour is never the only carrier of "someone
  // is waiting behind this column" — colour alone excludes anyone who cannot separate the two hues.
  const worst = live[tones.indexOf(tone)];
  const state = worst === undefined ? "" : ` · ${sessionStateLabel(worst)}`;
  return (
    <span
      data-testid={`live-count-${columnId}`}
      title={`${String(live.length)} live session${live.length === 1 ? "" : "s"}${state}`}
      className={`flex items-center gap-1 text-xs tabular-nums ${TONE_TEXT[tone]}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${TONE_DOT[tone]}`} />
      {live.length}
    </span>
  );
}

interface DroppableColumnProps {
  readonly columnId: string;
  readonly label: string;
  readonly collapsible: boolean;
  readonly tasks: readonly EnrichedTask[];
  readonly boardId: string;
  // `tab` opens the modal on that section instead of the default (the card's log badge → "log").
  readonly onTaskEdit: (task: EnrichedTask, tab?: Tab) => void;
  readonly onOpenSession: (env: string, paneId: string, awaitAgent?: boolean, title?: string) => void;
  readonly onDetachSession: (taskId: string, env: string, paneId: string, sessionId: string | null) => void;
  readonly onCloseSession: (taskId: string, env: string, paneId: string, sessionId: string | null) => Promise<void>;
  readonly onResumeSession: (taskId: string, env: string, paneId: string, sessionId: string | null) => void;
}

function DroppableColumn({ columnId, label, collapsible, tasks, boardId, onTaskEdit, onOpenSession, onDetachSession, onCloseSession, onResumeSession }: DroppableColumnProps): JSX.Element {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${columnId}`, data: { type: "column", columnId } });
  // Closed columns start collapsed on every load (in-memory only, no persistence). Toggle to peek.
  const [collapsed, setCollapsed] = useState(collapsible);

  if (collapsible && collapsed) {
    return (
      // Collapsed strip is BOTH click-to-expand and a drop target — a card can be dropped straight onto
      // it without expanding. The 8px drag-activation lives on the draggable card, so a real
      // drop is owned by the card's sensor and never fires this button's onClick.
      <button
        ref={setNodeRef}
        type="button"
        onClick={() => { setCollapsed(false); }}
        className={`flex flex-col items-center gap-2 shrink-0 w-10 py-3 rounded-lg transition-colors ${isOver ? "bg-muted ring-2 ring-primary" : "bg-muted/40 hover:bg-muted"}`}
        title={`Show ${label} — or drop a card here to move it in`}
      >
        <LiveSessionCount columnId={columnId} tasks={tasks} />
        <span data-testid={`task-count-${columnId}`} className="text-muted-foreground text-xs">{tasks.length}</span>
        {/* Vertical label — market best-practice for a collapsed kanban column. */}
        <span
          className="text-muted-foreground text-sm font-medium whitespace-nowrap"
          style={{ writingMode: "vertical-rl" }}
        >{label}</span>
      </button>
    );
  }

  return (
    <div className="flex flex-col min-w-[240px] flex-1">
      <h3 className="text-muted-foreground text-sm font-medium px-2 pb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 min-w-0">
          <span className="truncate">{label}</span>
          <LiveSessionCount columnId={columnId} tasks={tasks} />
        </span>
        {collapsible && (
          <button
            type="button"
            onClick={() => { setCollapsed(true); }}
            className="text-muted-foreground hover:text-foreground text-xs leading-none px-1"
            title={`Collapse ${label}`}
          >‹‹</button>
        )}
      </h3>
      {/* Each column scrolls its OWN cards (the board scrolls horizontally only). This is what keeps
          drag-and-drop honest: dnd-kit measures a drop target with getBoundingClientRect(), so when a
          column's cards spilled out of a box clamped to the visible height, anything dropped on the
          scrolled-past part fell outside every droppable rect and `pointerWithin` reported no target —
          handleDragEnd then returned silently. Scrolling here makes the drop target and the scroll
          viewport the same box, so the pointer is always inside it. It also keeps the column heading
          above in view instead of scrolling away with the cards. */}
      <div ref={setNodeRef} className={`flex flex-col gap-2 flex-1 min-h-24 overflow-y-auto p-2 rounded-lg transition-colors ${isOver ? "bg-muted" : ""}`}>
        {tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            boardId={boardId}
            onEdit={() => { onTaskEdit(task); }}
            onOpenLog={() => { onTaskEdit(task, "log"); }}
            onOpenSession={onOpenSession}
            onDetachSession={(env, paneId, sessionId) => { onDetachSession(task.id, env, paneId, sessionId); }}
            onCloseSession={(env, paneId, sessionId) => onCloseSession(task.id, env, paneId, sessionId)}
            onResumeSession={(env, paneId, sessionId) => { onResumeSession(task.id, env, paneId, sessionId); }}
          />
        ))}
      </div>
    </div>
  );
}

interface Props {
  readonly boardState: BoardState;
  readonly boards: readonly BoardType[];
  readonly onBoardStateChange: () => void; // triggers re-fetch
  readonly onOpenSession: (env: string, paneId: string, awaitAgent?: boolean, title?: string) => void;
  readonly onMarkOptimistic: (key: string, state: OptimisticState) => void;
  readonly onClearOptimistic: (key: string) => void;
  // The Health panel's "Fix issues" click, relayed from App (SideRail is this component's sibling,
  // not its child). Consumed once: creates an ad-hoc task, opens it straight to the Run tab with
  // `preset` pre-selected, then calls onFixIssuesConsumed so a re-render never repeats the create.
  readonly pendingFixIssues: { readonly title: string; readonly description: string; readonly preset: SpawnPreset } | null;
  readonly onFixIssuesConsumed: () => void;
}

export function Board({
  boardState, boards, onBoardStateChange, onOpenSession, onMarkOptimistic, onClearOptimistic,
  pendingFixIssues, onFixIssuesConsumed,
}: Props): JSX.Element {
  const { board, tasks, envs } = boardState;
  const [editingTask, setEditingTask] = useState<EnrichedTask | null>(null);
  // Set alongside editingTask only by the fix-issues flow below; TaskEditModal renders it as an
  // ephemeral, unsaved preset ahead of `board.spawnPresets` and pre-selects it. Cleared with the modal.
  const [fixPreset, setFixPreset] = useState<SpawnPreset | null>(null);
  // The section the modal opens on; set with editingTask by the card's log badge, cleared with it.
  const [editingTab, setEditingTab] = useState<Tab | undefined>(undefined);
  const actions = useCardActions({ board, tasks, onChanged: onBoardStateChange, onMarkOptimistic, onClearOptimistic });

  // Mutated during render, read inside the effect's async callback below — the "latest ref" pattern.
  // NOT a dependency: reading a fresher board.id at resolve time is the point, not re-running on it.
  const latestBoardId = useRef(board.id);
  latestBoardId.current = board.id;

  useEffect(() => {
    if (pendingFixIssues === null) return;
    const request = pendingFixIssues;
    const requestBoardId = board.id;
    // Consumed SYNCHRONOUSLY, before the request ever reaches the network. A consume tied to promise
    // settlement (the previous shape here) left the request stuck in App's state forever whenever this
    // effect's run never got to finish uncancelled (the operator navigates away mid-request) — the
    // NEXT mount would then fire create AGAIN for the same click. Consuming here means the request is
    // spent the instant it is seen, independent of how this run ends.
    //
    // That synchronous consume itself immediately re-renders App with pendingFixIssues cleared, which
    // is a DEP CHANGE this same effect reacts to — an earlier version guarded the success path on a
    // `cancelled` flag flipped by this effect's own cleanup, which that self-triggered re-render trips
    // before the network call ever returns: the task got created, but the modal never opened and
    // nothing else fired. `cancelled` conflated "this effect's deps changed" with "the operator moved
    // to different board" — only the latter should block opening the modal.
    onFixIssuesConsumed();
    api.tasks.create(board.id, { title: request.title, description: request.description })
      .then((created) => {
        onBoardStateChange();
        // A genuine board switch since the request was made — DON'T show board A's new task while
        // this instance is now rendering board B. Anything else (this effect's own consume re-running
        // it, or true unmount) is safe to fall through: React 18 no-ops a state update on an unmounted
        // component, and a re-run with the SAME board must still open the modal.
        if (latestBoardId.current !== requestBoardId) return;
        // The route answers with the frame shape, without the log's counters. Placeholders until the
        // next frame carries the card: the modal renders the live card from `tasks` once it does.
        setEditingTask({ ...created, sessions: [], logCount: 0, noteCount: 0, lastLogAtMs: null });
        setFixPreset(request.preset);
      })
      .catch((err: unknown) => {
        window.alert(`Create task failed: ${err instanceof Error ? err.message : String(err)}`);
      });
  }, [pendingFixIssues, board.id, onBoardStateChange, onFixIssuesConsumed]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  );

  const { moveNeedingConfirmation, setPendingMove } = actions;

  const handleDragEnd = async (event: DragEndEvent): Promise<void> => {
    const { active, over } = event;
    if (over === null) return;

    const taskDragResult = TaskDragDataSchema.safeParse(active.data.current);
    if (taskDragResult.success) {
      // Column-move flow
      const taskId = taskDragResult.data.taskId;

      const overColResult = ColumnDropDataSchema.safeParse(over.data.current);
      const overId = over.id;
      const newColumnId = overColResult.success
        ? overColResult.data.columnId
        : typeof overId === "string"
          ? overId.replace("col:", "")
          : "";

      if (newColumnId !== "" && tasks.find((t) => t.id === taskId)?.status !== newColumnId) {
        const pending = moveNeedingConfirmation(taskId, newColumnId);
        // Nothing is written yet: the card snaps back until the dialog is answered.
        if (pending !== null) { setPendingMove(pending); return; }
        try {
          await api.tasks.update(board.id, taskId, { status: newColumnId });
        } catch (err) {
          // A failed move only snaps back, so say why and re-sync.
          window.alert(`Move failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        onBoardStateChange();
      }
    }
  };

  const tasksByColumn = new Map<string, EnrichedTask[]>();
  for (const col of board.columns) tasksByColumn.set(col.id, []);
  for (const task of tasks) {
    const col = tasksByColumn.get(task.status);
    if (col !== undefined) col.push(task);
    else (tasksByColumn.get(defaultColumnId(board.columns) ?? "") ?? []).push(task);
  }

  function handleClose(): void {
    setEditingTask(null);
    setFixPreset(null);
    setEditingTab(undefined);
  }

  // Remove a single session link from a task (the ✕ on a session row). Uses the existing detach route;
  // the session itself is untouched (it just becomes unassigned again). Refresh to reflect the drop.
  function handleDetachSession(taskId: string, env: string, paneId: string, sessionId: string | null): void {
    void api.tasks.detach(board.id, taskId, env, paneId, sessionId)
      .then(() => { onBoardStateChange(); })
      .catch((err: unknown) => { window.alert(`Detach failed: ${err instanceof Error ? err.message : String(err)}`); });
  }

  // Restart a detached session, then open it.
  function handleResumeSession(taskId: string, env: string, paneId: string, sessionId: string | null): void {
    const title = tasks.find((t) => t.id === taskId)?.title;
    void actions.resumeSession(taskId, env, paneId, sessionId)
      .then((link) => { onOpenSession(link.env, link.paneId, true, title); })
      .catch((err: unknown) => { console.error(err); });
  }

  return (
    <>
      <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragEnd={(e) => { void handleDragEnd(e); }}>
        {/* The board's only scroll container, in BOTH axes: a non-visible `overflow-x` forces
            `overflow-y` to compute to `auto` as well (CSS Overflow 3). `flex-1` (never `h-full`) is
            what makes it fit: it is a flex item of a column that ALSO holds the board-title row, so
            height:100% would overflow that column by the title's height and the column clips
            (overflow-hidden) — which is how the bottom of this scroll viewport went missing. No
            `min-h-0` needed to defeat the flex auto-min floor: a scroll container's is already 0. */}
        <div className="flex gap-4 p-4 overflow-x-auto flex-1">
          {board.columns.map((col) => (
            <DroppableColumn
              key={`${col.id}:${col.type ?? ""}`}
              columnId={col.id}
              label={col.label}
              collapsible={col.type === "closed"}
              tasks={tasksByColumn.get(col.id) ?? []}
              boardId={board.id}
              onTaskEdit={(task, tab) => { setEditingTask(task); setEditingTab(tab); }}
              onOpenSession={onOpenSession}
              onDetachSession={handleDetachSession}
              onCloseSession={actions.closeSession}
              onResumeSession={handleResumeSession}
            />
          ))}
        </div>
      </DndContext>

      {editingTask !== null && (
        // Keyed on task id: the fix-issues flow can swap cards under an open dialog, which must remount.
        <CardDialog
          key={editingTask.id}
          task={editingTask}
          board={board}
          tasks={tasks}
          boards={boards}
          envs={envs}
          onChanged={onBoardStateChange}
          onMarkOptimistic={onMarkOptimistic}
          onClearOptimistic={onClearOptimistic}
          onOpenSession={onOpenSession}
          onClose={handleClose}
          initialTab={fixPreset === null ? editingTab : "run"}
          extraPreset={fixPreset}
        />
      )}

      <ClosedMoveQuestion actions={actions} />
    </>
  );
}
