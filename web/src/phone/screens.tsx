// Minimal stand-ins until the real Recent, Board, card and New screens land.
import type { EnrichedTask } from "@shared/board-schema";
import { isLiveLink, isWaiting } from "@shared/session-state";
import type { JSX } from "react";

import type { PhoneData } from "./use-phone-data";
import type { Layer } from "./use-phone-nav";
import { useHoldLayout } from "../lib/layout-hold";

// The delay hides the instant between switching streams and the first frame.
export const STALE = "transition-opacity data-[stale=true]:opacity-60 data-[stale=true]:delay-500";

const NOTE = "p-4 text-muted-foreground";
const ROW = "block min-h-11 w-full min-w-0 truncate text-left";

interface ScreenProps {
  readonly data: PhoneData;
  readonly onPush: (layer: Layer) => void;
}

export function RecentScreen({ data, onPush }: ScreenProps): JSX.Element {
  if (data.recent === null) return <p className={NOTE}>Loading…</p>;
  if (data.recent.length === 0) return <p className={NOTE}>No sessions yet</p>;
  return (
    <ul className="flex flex-col gap-3 p-3">
      {data.recent.map(({ boardId, boardLabel, task }) => {
        const live = task.sessions.filter(isLiveLink);
        const waiting = live.some((s) => isWaiting(s.live));
        return (
          <li key={`${boardId}/${task.id}`} data-waiting={waiting}
              className="rounded-lg border border-border bg-card p-3 data-[waiting=true]:border-destructive">
            <button type="button" className={ROW} onClick={() => { onPush({ kind: "card", boardId, taskId: task.id }); }}>
              <h2 className="truncate font-semibold">{task.title}</h2>
            </button>
            <p className="text-xs text-muted-foreground">{boardLabel}</p>
            {live.map((s) => (
              <button key={`${s.env}:${s.paneId}`} type="button" className={ROW} onClick={() => {
                onPush({ kind: "session", session: {
                  env: s.env, paneId: s.paneId, sessionId: s.sessionId, boardId, taskId: task.id,
                  title: task.title, awaitAgent: false,
                } });
              }}>{s.name}</button>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

export function BoardScreen({ data, boardId, onPush }: ScreenProps & { readonly boardId: string | null }): JSX.Element {
  if (data.boardsError !== null && boardId === null) {
    return (
      <div className="flex flex-col items-center gap-3 p-4">
        <p className="text-sm text-destructive">Failed to load boards: {data.boardsError}</p>
        <button type="button" onClick={data.refresh}
                className="min-h-11 rounded bg-primary px-4 text-primary-foreground">Retry</button>
      </div>
    );
  }
  if (boardId === null) return <p className={NOTE}>{data.boardsLoaded ? "No boards" : "Loading…"}</p>;
  if (data.boardState === null) return <p className={NOTE}>Loading…</p>;
  return (
    <ul className="flex flex-col gap-2 p-3">
      {data.boardState.tasks.map((task) => (
        <li key={task.id}>
          <button type="button" className={ROW} onClick={() => { onPush({ kind: "card", boardId, taskId: task.id }); }}>
            {task.title}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function NewScreen(): JSX.Element {
  return <p className={NOTE}>Starting a session from the phone is not available yet.</p>;
}

interface CardProps {
  readonly task: EnrichedTask | undefined;
  readonly gone: boolean;
  readonly stale: boolean;
}

export function CardScreen({ task, gone, stale }: CardProps): JSX.Element {
  useHoldLayout();
  const missing = gone ? "This card is no longer on this board." : "Loading…";
  return <p data-stale={stale} className={`${NOTE} ${STALE}`}>{task === undefined ? missing : task.description}</p>;
}
