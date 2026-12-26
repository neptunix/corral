import type { SessionLink } from "@shared/board-schema";
import { useCallback, useEffect, useRef, useState, type JSX } from "react";

import { PhoneHeader, SCREEN, StreamNotice } from "./PhoneHeader";
import type { PhoneData } from "./use-phone-data";
import type { Layer, PhoneNav } from "./use-phone-nav";
import { CardDialog } from "../components/CardDialog";
import { linkOnPane } from "../lib/session-live";
import { TOUCH_TARGETS } from "../lib/touch-targets";

const noop = (): void => undefined;
const GONE = "This card is no longer on this board.";

function DiscardQuestion({ onKeep, onDiscard }: {
  readonly onKeep: () => void; readonly onDiscard: () => void;
}): JSX.Element {
  return (
    <div className={`fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 ${TOUCH_TARGETS}`}>
      <div role="alertdialog" aria-modal="true" aria-label="Discard changes?"
           className="w-full max-w-sm rounded-lg border border-border bg-card p-4 text-foreground">
        <p className="mb-4 font-semibold">Discard changes?</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onKeep} className="rounded px-4 text-sm text-muted-foreground">Keep editing</button>
          <button type="button" onClick={onDiscard}
                  className="rounded bg-destructive px-4 text-sm text-destructive-foreground">Discard</button>
        </div>
      </div>
    </div>
  );
}

interface Props {
  readonly layer: Extract<Layer, { readonly kind: "card" }>;
  readonly data: PhoneData;
  readonly nav: PhoneNav;
}

export function CardLayer({ layer, data, nav }: Props): JSX.Element {
  const { boardId, taskId } = layer;
  const { current, tasks } = data.boardTasks(boardId);
  const task = tasks.find((t) => t.id === taskId);
  const [opened, setOpened] = useState(task);
  if (opened === undefined && task !== undefined) setOpened(task);
  // The last board seen: a dirty editor outlives its board.
  const found = data.boardState?.board.id === boardId ? data.boardState.board : data.boards.find((b) => b.id === boardId);
  const [board, setBoard] = useState(found);
  if (found !== undefined && found !== board) setBoard(found);

  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const busyRef = useRef(false);
  const dirtyRef = useRef(false);
  const onBusy = useCallback((next: boolean): void => { busyRef.current = next; setBusy(next); }, []);
  const onDirty = useCallback((next: boolean): void => { dirtyRef.current = next; setDirty(next); }, []);
  const spawned = useRef<SessionLink | null>(null);

  const { setGuard, pop, push, remove, top, replaceTop } = nav;
  useEffect(() => {
    setGuard(() => {
      if (busyRef.current) return false;
      if (!dirtyRef.current) return true;
      setAsking(true);
      return false;
    });
    return () => { setGuard(null); };
  }, [setGuard]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // A late reply must not close a card that is gone, nor one still writing.
  const close = (): void => {
    if (mounted.current && !busyRef.current) remove(layer);
  };

  // A write in flight may take the card off the board before its reply closes the dialog.
  const lost = current && task === undefined && !busy;
  const gone = lost && !dirty;
  const header = (
    <>
      <PhoneHeader title={task?.title ?? opened?.title ?? "Card"} onBack={pop} />
      <StreamNotice streamDown={data.streamDown} />
      {lost && !gone && <p role="status" className="shrink-0 bg-warning/15 px-4 py-1 text-xs">{GONE}</p>}
    </>
  );

  if (gone || opened === undefined || board === undefined) {
    return (
      <section className={SCREEN}>
        {header}
        <p className="p-4 text-muted-foreground">{gone ? GONE : "Loading…"}</p>
      </section>
    );
  }
  return (
    <>
      <CardDialog
        task={opened}
        board={board}
        tasks={tasks}
        boards={data.boards}
        envs={data.global?.envs ?? {}}
        onChanged={data.refresh}
        onMarkOptimistic={noop}
        onClearOptimistic={noop}
        onOpenSession={(env, paneId, awaitAgent = false, title = "", keepCard = false) => {
          const same = (s: SessionLink): boolean => s.env === env && s.paneId === paneId;
          // The task list may not carry a session spawned a moment ago.
          const link = spawned.current !== null && same(spawned.current)
            ? spawned.current
            : linkOnPane(tasks.find((t) => t.id === taskId)?.sessions ?? [], env, paneId, null);
          const next: Layer = { kind: "session", session: {
            env, paneId, sessionId: link?.sessionId ?? null, boardId, taskId, title, awaitAgent,
          } };
          if (keepCard || top() !== layer) { push(next); return; }
          // One terminal at most: two attaches to a pane fight for it.
          for (const l of nav.layers) if (l.kind === "session") remove(l);
          // In place: a history entry added after an await may be skipped by Back.
          replaceTop(next);
        }}
        onSpawned={(link) => { spawned.current = link; }}
        onClose={close}
        fullScreen
        header={header}
        onDirtyChange={onDirty}
        onBusyChange={onBusy}
      />
      {asking && <DiscardQuestion onKeep={() => { setAsking(false); }} onDiscard={close} />}
    </>
  );
}
