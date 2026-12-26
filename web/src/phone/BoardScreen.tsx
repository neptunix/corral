import { defaultColumnId, type BoardFrame, type EnrichedTask } from "@shared/board-schema";
import type { AttentionMap } from "@shared/schema";
import { useLayoutEffect, useRef, useState, type JSX } from "react";

import { PhoneCard } from "./PhoneCard";
import type { PhoneData } from "./use-phone-data";
import type { Layer } from "./use-phone-nav";
import { pickColumn, readColumn, rememberColumn } from "../lib/column-pick";
import { PRIORITY_LABEL, PRIORITY_STYLE } from "../lib/priority";
import { liveSessionsIn } from "../lib/session-live";
import { TONE_DOT, isLiveLink, sessionStateLabel, sessionStateTone, worstTone } from "../lib/session-state";

const NOTE = "p-4 text-muted-foreground";

// Board frames carry no activity time of their own.
function activityAt(task: EnrichedTask, attention: AttentionMap): number {
  return Math.max(
    task.lastLogAtMs ?? 0,
    task.updatedAt * 1000,
    ...task.sessions.filter(isLiveLink).map((s) => attention[`${s.env}:${s.paneId}`]?.since ?? 0),
  );
}

function ColumnChip({ label, tasks, selected, onSelect }: {
  readonly label: string; readonly tasks: readonly EnrichedTask[];
  readonly selected: boolean; readonly onSelect: () => void;
}): JSX.Element {
  const live = liveSessionsIn(tasks);
  const tones = live.map(sessionStateTone);
  const tone = worstTone(tones);
  const worst = live[tones.indexOf(tone)];
  const note = worst === undefined ? ""
    : `, ${String(live.length)} live session${live.length === 1 ? "" : "s"} · ${sessionStateLabel(worst)}`;
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected}
            aria-label={`${label} ${String(tasks.length)}${note}`}
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-card px-3 text-sm text-muted-foreground aria-pressed:bg-primary/20 aria-pressed:text-foreground">
      <span className="max-w-40 truncate">{label}</span>
      <span className="tabular-nums">{tasks.length}</span>
      {worst !== undefined && <span data-testid="live-dot" className={`h-1.5 w-1.5 shrink-0 rounded-full ${TONE_DOT[tone]}`} />}
    </button>
  );
}

interface Props {
  readonly data: PhoneData;
  readonly boardId: string | null;
  readonly onPush: (layer: Layer) => void;
  /** Names the board and column on screen. */
  readonly onView: (view: string) => void;
}

export function BoardScreen({ data, boardId, onPush, onView }: Props): JSX.Element {
  const [picked, setPicked] = useState<{ readonly boardId: string; readonly columnId: string } | null>(null);
  const columnId = boardId === null || data.boardState === null ? null
    : pickColumn(data.boardState.board.columns, picked?.boardId === boardId ? picked.columnId : readColumn(boardId));
  const view = boardId === null || columnId === null ? null : `${boardId}/${columnId}`;
  useLayoutEffect(() => { if (view !== null) onView(view); }, [view, onView]);
  const chips = useRef<HTMLDivElement>(null);
  const openedBoard = view === null ? null : boardId;
  useLayoutEffect(() => {
    const row = chips.current;
    const chip = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (row !== null && chip) row.scrollLeft = chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2;
  }, [openedBoard]);

  if (data.boardsError !== null && boardId === null) {
    return (
      <div className="flex flex-col items-center gap-3 p-4">
        <p className="text-sm text-destructive [overflow-wrap:anywhere]">Failed to load boards: {data.boardsError}</p>
        <button type="button" onClick={data.refresh}
                className="min-h-11 rounded bg-primary px-4 text-primary-foreground">Retry</button>
      </div>
    );
  }
  if (boardId === null) return <p className={NOTE}>{data.boardsLoaded ? "No boards" : "Loading…"}</p>;
  if (data.boardState === null) return <p className={NOTE}>Loading…</p>;

  const { board, tasks } = data.boardState;
  if (columnId === null) return <p className={NOTE}>This board has no columns</p>;

  // As on the desktop: a task with an unknown status sits in the default column.
  const known = new Set(board.columns.map((c) => c.id));
  const fallback = defaultColumnId(board.columns);
  const tasksIn = (id: string): EnrichedTask[] =>
    tasks.filter((t) => (known.has(t.status) ? t.status : fallback) === id);
  const shown = tasksIn(columnId);

  return (
    <>
      <div ref={chips} role="group" aria-label="Columns"
           className="sticky top-0 z-10 flex gap-2 overflow-x-auto border-b border-border bg-background px-3 py-2">
        {board.columns.map((c) => (
          <ColumnChip key={c.id} label={c.label} tasks={tasksIn(c.id)} selected={c.id === columnId}
                      onSelect={() => { rememberColumn(boardId, c.id); setPicked({ boardId, columnId: c.id }); }} />
        ))}
      </div>
      {shown.length === 0 ? <p className={NOTE}>No cards</p> : (
        <ul className="flex flex-col gap-3 p-3">
          {shown.map((task) => (
            <PhoneCard key={task.id} boardId={boardId} task={task} envs={data.boardState?.envs ?? {}} onPush={onPush}
                       atMs={activityAt(task, data.global?.attention ?? {})}
                       meta={task.priority === null ? null : (
                         <span className={`rounded px-1.5 py-0.5 font-mono ${PRIORITY_STYLE[task.priority] ?? ""}`}>
                           {PRIORITY_LABEL[task.priority] ?? task.priority}
                         </span>
                       )} />
          ))}
        </ul>
      )}
    </>
  );
}

interface ListProps {
  readonly boards: readonly BoardFrame[];
  readonly waiting: Readonly<Record<string, number>>;
  readonly current: string | null;
  readonly onPick: (boardId: string) => void;
}

export function BoardList({ boards, waiting, current, onPick }: ListProps): JSX.Element {
  if (boards.length === 0) return <p className={NOTE}>No boards</p>;
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto p-2">
      {boards.map((b) => {
        const count = waiting[b.id] ?? 0;
        return (
          <li key={b.id}>
            <button type="button" onClick={() => { onPick(b.id); }} aria-current={b.id === current}
                    aria-label={count > 0 ? `${b.label}, ${String(count)} waiting` : b.label}
                    className="flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg px-3 text-left aria-[current=true]:bg-primary/20">
              <span className="min-w-0 flex-1 truncate">{b.label}</span>
              {count > 0 && (
                <span className="h-5 min-w-5 shrink-0 rounded-full bg-destructive px-1 text-center text-xs leading-5 text-destructive-foreground">
                  {count}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
