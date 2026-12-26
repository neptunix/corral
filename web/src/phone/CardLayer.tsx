import { useCallback, useEffect, useRef, useState, type JSX } from "react";

import { PhoneHeader, StreamNotice } from "./PhoneHeader";
import type { PhoneData } from "./use-phone-data";
import type { PhoneNav } from "./use-phone-nav";
import { CardDialog } from "../components/CardDialog";
import { useHoldLayout } from "../lib/layout-hold";
import { TOUCH_TARGETS } from "../lib/touch-targets";

const SCREEN = "fixed inset-x-0 top-0 z-50 flex h-[100dvh] flex-col bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] text-foreground";
const noop = (): void => undefined;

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
  readonly boardId: string;
  readonly taskId: string;
  readonly data: PhoneData;
  readonly nav: PhoneNav;
}

export function CardLayer({ boardId, taskId, data, nav }: Props): JSX.Element {
  useHoldLayout();
  const { current, tasks } = data.boardTasks(boardId);
  const task = tasks.find((t) => t.id === taskId);
  const board = data.boardState?.board.id === boardId ? data.boardState.board : data.boards.find((b) => b.id === boardId);
  const [opened, setOpened] = useState(task);
  if (opened === undefined && task !== undefined) setOpened(task);

  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const dirtyRef = useRef(false);
  const onBusy = useCallback((next: boolean): void => { busyRef.current = next; setBusy(next); }, []);
  const onDirty = useCallback((next: boolean): void => { dirtyRef.current = next; }, []);

  const { setGuard, pop, push } = nav;
  useEffect(() => {
    setGuard(() => {
      if (busyRef.current) return false;
      if (!dirtyRef.current) return true;
      setAsking(true);
      return false;
    });
    return () => { setGuard(null); };
  }, [setGuard]);
  const close = (): void => { setGuard(null); pop(); };

  // A write in flight may take the card off the board before its reply closes the dialog.
  const gone = current && task === undefined && !busy;
  const header = (
    <>
      <PhoneHeader title={task?.title ?? opened?.title ?? "Card"} onBack={pop} />
      <StreamNotice streamDown={data.streamDown} />
    </>
  );

  if (gone || opened === undefined || board === undefined) {
    return (
      <section className={SCREEN}>
        {header}
        <p className="p-4 text-muted-foreground">{gone ? "This card is no longer on this board." : "Loading…"}</p>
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
        onOpenSession={(env, paneId, awaitAgent = false, title = "") => {
          const link = tasks.find((t) => t.id === taskId)?.sessions.find((s) => s.env === env && s.paneId === paneId);
          push({ kind: "session", session: {
            env, paneId, sessionId: link?.sessionId ?? null, boardId, taskId, title, awaitAgent,
          } });
        }}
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
