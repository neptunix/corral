import { presetLabel, type BoardFrame } from "@shared/board-schema";
import { useEffect, useState, type JSX, type ReactNode } from "react";

import { taskBrief, type NewSession } from "./use-new-session";
import type { PhoneData } from "./use-phone-data";
import type { Layer } from "./use-phone-nav";
import { EnvSelect, ModelSelect, RemoteControlToggle, StartCommandSelect, TargetSelect } from "../components/SpawnFields";
import { readNewBoard, rememberNewBoard } from "../lib/new-form-store";
import { TOUCH_TARGETS } from "../lib/touch-targets";
import { EMPTY_DESCRIPTION_WARNING, SEND_TASK, useSpawnForm, type SpawnEnvOption } from "../lib/use-spawn-form";

const LABEL = "mb-1 block text-xs text-muted-foreground";
const INPUT = "w-full min-w-0 rounded border border-border bg-card px-3 py-2 text-foreground disabled:opacity-50";
const SECONDARY = "rounded border border-border px-4 text-sm disabled:opacity-50";
const START = "w-full rounded-lg bg-success py-3 font-semibold text-success-foreground disabled:opacity-50";

interface Props {
  readonly data: PhoneData;
  readonly session: NewSession;
  /** The board last viewed. */
  readonly viewed: string | null;
  /** A layer is over the screen. */
  readonly covered: boolean;
  readonly onPush: (layer: Layer) => void;
}

export function NewScreen({ data, session, viewed, covered, onPush }: Props): JSX.Element {
  const { draft, busy, edit } = session;
  const [remembered] = useState(readNewBoard);
  const [options, setOptions] = useState(false);
  const locked = draft.createdTaskId !== null;
  const find = (id: string | null): BoardFrame | undefined => data.boards.find((b) => b.id === id);
  // A card stays on the board it was made on, whatever is remembered.
  const board = locked ? find(draft.boardId) : find(draft.boardId) ?? find(remembered) ?? find(viewed) ?? data.boards[0];
  const envs = Object.entries(data.global?.envs ?? {})
    .map(([id, e]) => ({ id, label: e.label ?? id, reachable: e.reachable }));

  const { refresh } = data;
  // Board defaults may have changed since the list was read.
  useEffect(() => { refresh(); }, [refresh]);
  const { refreshCard } = session;
  // Open card may have changed the text.
  useEffect(() => { if (!covered) refreshCard(); }, [covered, refreshCard]);

  return (
    <div className={`flex min-h-full min-w-0 flex-col ${TOUCH_TARGETS}`}>
      <div className="flex flex-col gap-3 p-4">
        <div>
          <label htmlFor="new-title" className={LABEL}>Title</label>
          <input id="new-title" className={INPUT} value={draft.title} disabled={busy}
                 onChange={(e) => { edit({ title: e.target.value }); }} />
        </div>
        <div>
          <label htmlFor="new-what" className={LABEL}>What to do</label>
          <textarea id="new-what" rows={5} className={`${INPUT} resize-none`} value={draft.description} disabled={busy}
                    onChange={(e) => { edit({ description: e.target.value }); }} />
          {draft.description.trim() === "" && (
            <p className="text-xs text-warning">{EMPTY_DESCRIPTION_WARNING}</p>
          )}
        </div>
        <div>
          <label htmlFor="new-board" className={LABEL}>Board</label>
          <select id="new-board" className={INPUT} value={board?.id ?? ""} disabled={busy || locked}
                  onChange={(e) => { rememberNewBoard(e.target.value); edit({ boardId: e.target.value, command: null }); }}>
            {data.boards.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
          </select>
        </div>
      </div>
      {board !== undefined ? (
        // The form reads the board's default and the environments once, when it mounts.
        <SpawnSection key={`${board.id}:${String(envs.length > 0)}`} board={board} envs={envs} session={session}
                      options={options} onToggle={() => { setOptions((o) => !o); }} onPush={onPush} />
      ) : (
        <Footer>
          {data.boardsError !== null ? (
            <>
              <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">Failed to load boards: {data.boardsError}</p>
              <button type="button" onClick={data.refresh} className={SECONDARY}>Retry</button>
            </>
          ) : data.boardsLoaded && (
            <p className="text-sm text-muted-foreground">{locked ? "The board of this card is gone." : "No boards"}</p>
          )}
          <Notices session={session} />
          {(locked || draft.pending !== null) && <button type="button" onClick={session.startOver} disabled={busy} className={SECONDARY}>Start over</button>}
          <button type="button" disabled className={START}>Start</button>
        </Footer>
      )}
    </div>
  );
}

function Footer({ children }: { readonly children: ReactNode }): JSX.Element {
  return (
    <div className="sticky bottom-0 mt-auto flex flex-col gap-2 bg-background px-4 pb-4 pt-2">{children}</div>
  );
}

function Notices({ session }: { readonly session: NewSession }): JSX.Element {
  const { error, started } = session;
  return (
    <>
      {error !== null && (
        <p role="alert" className="max-h-24 overflow-y-auto whitespace-pre-wrap text-sm text-destructive [overflow-wrap:anywhere]">{error}</p>
      )}
      {started !== null && (
        <div className="flex min-w-0 items-center gap-2">
          <p role="status" className="min-w-0 flex-1 truncate text-sm">Started: {started.title}</p>
          <button type="button" onClick={session.openStarted} className={SECONDARY}>Open terminal</button>
        </div>
      )}
    </>
  );
}

interface SectionProps {
  readonly board: BoardFrame;
  readonly envs: readonly SpawnEnvOption[];
  readonly session: NewSession;
  readonly options: boolean;
  readonly onToggle: () => void;
  readonly onPush: (layer: Layer) => void;
}

function SpawnSection({ board, envs, session, options, onToggle, onPush }: SectionProps): JSX.Element {
  const { draft, busy } = session;
  const title = draft.title.trim();
  const preset = board.spawnPresets.find((p) => p.id === board.defaultSpawnPresetId);
  const fallback = preset?.id ?? SEND_TASK;
  const picked = draft.command?.boardId === board.id ? draft.command.choice : null;
  const known = picked === "" || picked === SEND_TASK || board.spawnPresets.some((p) => p.id === picked);
  const dropped = picked !== null && !known;
  const form = useSpawnForm({
    envs,
    presets: board.spawnPresets,
    defaultPresetId: fallback,
    choice: {
      id: picked === null || !known ? fallback : picked === "" ? null : picked,
      choose: (id) => { session.edit({ command: { boardId: board.id, choice: id ?? "" } }); },
    },
    brief: taskBrief(draft),
    onSpawn: (body) => session.run(board.id, body),
    onSpawned: session.opened,
  });
  const envName = envs.find((e) => e.id === form.env)?.label;
  const taskId = draft.createdTaskId;

  return (
    <>
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 px-4 pb-2">
        <div className="min-w-0">
          <label className={LABEL}>Where it runs</label>
          {envs.length > 1 && <div className="mb-2"><EnvSelect form={form} label="Environment" className={INPUT} /></div>}
          <TargetSelect form={form} label="Where it runs" className={INPUT} prefix={envName === undefined ? "" : `${envName} · `} />
        </div>
        <button type="button" onClick={onToggle} aria-expanded={options}
                className="flex w-full items-center justify-between text-sm text-muted-foreground">
          Options<span aria-hidden>{options ? "▴" : "▾"}</span>
        </button>
        {options && (
          <>
            <div className="min-w-0">
              <label className={LABEL}>Model</label>
              <ModelSelect form={form} label="Model" className={INPUT} />
            </div>
            <div className="min-w-0">
              <label className={LABEL}>Start command</label>
              <StartCommandSelect form={form} label="Start command" className={INPUT} />
            </div>
            <RemoteControlToggle form={form} />
          </>
        )}
      </fieldset>
      <Footer>
        {dropped && (
          <p className="text-sm text-warning [overflow-wrap:anywhere]">
            The start command you chose is no longer on this board. Start will use: {preset === undefined ? "Send the task" : presetLabel(preset)}.
          </p>
        )}
        <Notices session={session} />
        {(taskId !== null || draft.pending !== null) && (
          <div className="flex gap-2">
            {taskId !== null && (
              <button type="button" disabled={busy} className={`flex-1 ${SECONDARY}`}
                      onClick={() => { onPush({ kind: "card", boardId: board.id, taskId }); }}>Open card</button>
            )}
            <button type="button" disabled={busy} className={`flex-1 ${SECONDARY}`} onClick={session.startOver}>Start over</button>
          </div>
        )}
        <button type="button" disabled={busy || title === "" || !form.canSpawn} className={START}
                onClick={() => { void form.submit("open"); }}>
          {busy ? "Starting…" : "Start"}
        </button>
      </Footer>
    </>
  );
}
