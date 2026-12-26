import type { EnrichedTask, BoardFrame, Priority, SessionLink, SpawnPreset } from "@shared/board-schema";
import type { JSX, ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { SpawnFields } from "./SpawnFields";
import { TaskLogTab } from "./TaskLogTab";
import type { SpawnRequestBody } from "../lib/api";
import { TOUCH_TARGETS } from "../lib/touch-targets";
import type { TaskPatch } from "../lib/use-card-actions";
import type { LaunchMode, SpawnEnvOption } from "../lib/use-spawn-form";
import { EMPTY_DESCRIPTION_WARNING, useSpawnForm } from "../lib/use-spawn-form";
import { useVisualViewport } from "../lib/use-visual-viewport";
import { overlayStyle } from "../lib/visual-viewport";

interface Props {
  readonly task: EnrichedTask;
  readonly board: BoardFrame;
  readonly envs: readonly SpawnEnvOption[];
  // Rejects on a server refusal so handleSave can keep the modal open and show the message, instead
  // of closing on a failure it never saw (mirrors BoardSettingsModal's onSave contract).
  // Full screen sends only the fields that differ from `before`, the card as last written.
  readonly onSave: (patch: TaskPatch, before?: EnrichedTask) => Promise<void>;
  // Same reject-on-refusal contract as onSave.
  readonly onDelete: () => Promise<void>;
  readonly onSpawn: (body: SpawnRequestBody) => Promise<SessionLink>;
  readonly onOpenSession: (env: string, paneId: string, awaitAgent?: boolean, title?: string) => void;
  readonly boards: readonly BoardFrame[];
  readonly onMove: (toBoardId: string) => Promise<void>;
  readonly onClose: () => void;
  // Both set only by the fix-issues flow (Board.tsx): opens straight to Run with a generated,
  // unsaved preset ahead of the board's own — never written to board.spawnPresets.
  readonly initialTab?: Tab | undefined;
  readonly extraPreset?: SpawnPreset | null | undefined;
  readonly fullScreen?: boolean;
  // Asked right after `onSave`: true when the status was not written.
  readonly isStatusHeld?: () => boolean;
  // A held status that has since been written.
  readonly movedTo?: string | null;
  // Full screen only; it takes over the top safe area.
  readonly header?: ReactNode;
  // True while closing would lose an edit.
  readonly onDirtyChange?: (dirty: boolean) => void;
  // True while a write or a start is in flight.
  readonly onBusyChange?: (busy: boolean) => void;
}

// The description grows with its content instead of standing at a fixed 11 rows — an empty
// description used to cost ~230px and push the spawn action off a laptop screen entirely.
const DESC_LINE_HEIGHT = 20; // text-sm
const DESC_CHROME = 18; // py-2 + 1px borders
const DESC_MIN_ROWS = 3;
const DESC_MAX_ROWS = 12;

const FULL_SCREEN = "fixed inset-x-0 top-0 h-[100dvh] flex z-50 bg-card pb-[env(safe-area-inset-bottom)] "
  + `pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] ${TOUCH_TARGETS}`;

export type Tab = "task" | "log" | "run";

export function TaskEditModal({
  task, board, envs, onSave, onDelete, onSpawn, onOpenSession, boards, onMove, onClose,
  initialTab, extraPreset, fullScreen = false, isStatusHeld, movedTo = null, header, onDirtyChange, onBusyChange,
}: Props): JSX.Element {
  const [tab, setTab] = useState<Tab>(initialTab ?? "task");
  // Edits are measured against the card as opened, not the live prop: a session rewriting the card
  // underneath must not make an untouched form look dirty and get the stale copy saved on launch.
  const [opened, setOpened] = useState(task);
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [priority, setPriority] = useState<Priority>(task.priority);
  const [status, setStatus] = useState(task.status);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [targetBoardId, setTargetBoardId] = useState(board.id);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [taskError, setTaskError] = useState<string | null>(null);
  // What the server last accepted from this dialog; `opened` still drives the Save button.
  const [saved, setSaved] = useState(task);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const viewport = useVisualViewport(fullScreen);

  // Spawn state lives HERE, not inside the fields, for two reasons: the submit button renders in this
  // modal's footer (so Save and the spawn action can never sit side by side and be misclicked), and the
  // state survives switching tabs, which unmounts the fields.
  const spawn = useSpawnForm({
    envs,
    // Ahead of the board's own presets and pre-selected below, so it renders through the SAME
    // dropdown an operator already knows (SpawnFields renders extraPreset's full text, not the
    // clamped preview it uses for a saved preset — see there for why).
    presets: extraPreset === null || extraPreset === undefined ? board.spawnPresets : [extraPreset, ...board.spawnPresets],
    defaultPresetId: extraPreset?.id ?? board.defaultSpawnPresetId,
    onSpawn,
    onSpawned: (link, mode) => {
      // Before closing, so a phone can swap this card for the terminal in place.
      if (mode === "open") onOpenSession(link.env, link.paneId, true, title.trim());
      finish();
    },
  });

  // Save is refused when nothing changed — the operator's actual complaint was hitting Save when they
  // meant to launch a session. BOTH sides are trimmed: handleSave sends the trimmed title, so a stored
  // title with surrounding whitespace (the server accepts one) would otherwise read as changed forever.
  const dirty = title.trim() !== opened.title.trim()
    || description !== opened.description
    || status !== opened.status
    || priority !== opened.priority;
  const launching = saving || spawn.spawning;
  const unsaved = title.trim() !== saved.title.trim()
    || description !== saved.description
    || status !== saved.status
    || priority !== saved.priority;
  const busy = saving || deleting || moving || spawn.spawning;
  // A move drops the form; a phone says so instead.
  const moveBlocked = fullScreen && unsaved;

  // An untouched phone form follows the card; it may have opened from an older copy.
  const [seen, setSeen] = useState(task);
  if (fullScreen && (task.title !== seen.title || task.description !== seen.description
    || task.status !== seen.status || task.priority !== seen.priority)) {
    setSeen(task);
    if (!unsaved && !busy) {
      setOpened(task);
      setSaved(task);
      setTitle(task.title);
      setDescription(task.description);
      setStatus(task.status);
      setPriority(task.priority);
    }
  }

  useEffect(() => {
    if (movedTo !== null) setSaved((s) => ({ ...s, status: movedTo }));
  }, [movedTo]);

  useEffect(() => {
    if (!unsaved) return;
    onDirtyChange?.(true);
    return () => { onDirtyChange?.(false); };
  }, [unsaved, onDirtyChange]);

  useEffect(() => {
    if (!busy) return;
    onBusyChange?.(true);
    return () => { onBusyChange?.(false); };
  }, [busy, onBusyChange]);

  // Lowers both flags first: a caller guarding dismissal must not block this one.
  function finish(): void {
    onDirtyChange?.(false);
    onBusyChange?.(false);
    onClose();
  }

  useEffect(() => {
    // A save, delete or spawn in flight must not let a dismissal race its refusal — the same reason the
    // overlay click and Cancel button below are guarded.
    function onKey(e: KeyboardEvent): void {
      if (e.key === "Escape" && !saving && !deleting && !moving && !spawn.spawning) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [onClose, saving, deleting, moving, spawn.spawning]);

  // Runs on tab change too: a textarea inside a just-mounted pane has to be measured after it is laid out.
  useLayoutEffect(() => {
    const el = descRef.current;
    if (el === null) return;
    const min = DESC_MIN_ROWS * DESC_LINE_HEIGHT + DESC_CHROME;
    const max = DESC_MAX_ROWS * DESC_LINE_HEIGHT + DESC_CHROME;
    el.style.height = "auto"; // shrink first, or scrollHeight only ever reports the current height
    const wanted = el.scrollHeight;
    el.style.height = `${String(Math.min(max, Math.max(min, wanted)))}px`;
    el.style.overflowY = wanted > max ? "auto" : "hidden";
  }, [description, tab]);

  async function saveCard(): Promise<boolean> {
    setTaskError(null);
    setSaving(true);
    try {
      const patch: TaskPatch = !fullScreen ? { title: title.trim(), description, status, priority } : {
        ...(title.trim() === saved.title.trim() ? {} : { title: title.trim() }),
        ...(description === saved.description ? {} : { description }),
        ...(status === saved.status ? {} : { status }),
        ...(priority === saved.priority ? {} : { priority }),
      };
      if (Object.keys(patch).length === 0) return true;
      await (fullScreen ? onSave(patch, saved) : onSave(patch));
      setSaved({ ...saved, ...patch, ...(isStatusHeld?.() === true ? { status: saved.status } : {}) });
      return true;
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSave(): Promise<void> {
    if (await saveCard()) finish();
  }

  // The new session reads the card from the server, so an unsaved description would never reach it.
  async function handleLaunch(mode: LaunchMode): Promise<void> {
    if (dirty && !(await saveCard())) return;
    await spawn.submit(mode);
  }

  async function handleDelete(): Promise<void> {
    setTaskError(null);
    setDeleting(true);
    try {
      await onDelete();
      finish();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  }

  async function handleMove(): Promise<void> {
    setMoving(true);
    setMoveError(null);
    try {
      await onMove(targetBoardId);
      finish(); // the task leaves the current board's view
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : String(err));
      setTargetBoardId(board.id);
    } finally {
      setMoving(false);
    }
  }

  const tabClass = (self: Tab, accent: boolean): string => {
    const base = "flex-1 sm:flex-none px-3.5 py-1.5 rounded-md text-sm whitespace-nowrap disabled:opacity-50";
    if (tab === self) return `${base} ${accent ? "bg-success/20 text-success font-semibold" : "bg-card text-foreground"}`;
    return `${base} ${accent ? "text-success font-semibold hover:bg-success/10" : "text-muted-foreground hover:text-foreground"}`;
  };

  return (
    <div className={fullScreen ? `${FULL_SCREEN} ${header === undefined ? "pt-[env(safe-area-inset-top)]" : ""}` : "fixed inset-0 bg-black/50 flex items-center justify-center z-50"} role="dialog" aria-modal="true"
      style={overlayStyle(viewport)}
      onClick={() => { if (!fullScreen && !saving && !deleting && !moving && !spawn.spawning) onClose(); }}>
      <div className={fullScreen ? "w-full min-h-0 flex flex-col" : "bg-card border border-border rounded-lg w-[min(900px,92vw)] max-h-[85vh] flex flex-col"} onClick={(e) => { e.stopPropagation(); }}>
        {header}

        <div className={`flex flex-col gap-3 px-4 sm:px-6 ${header === undefined ? "pt-5" : "pt-3"} pb-3.5 sm:flex-row sm:items-center sm:justify-between`}>
          {/* A phone header already names the card. */}
          <h2 className={header === undefined ? "text-foreground font-semibold" : "hidden"}>Edit task</h2>
          {/* Locked while a spawn is in flight: leaving this tab would put Save and Delete — both of
              which close the modal — back within reach of a click that would race the spawn's result. */}
          <div role="tablist" aria-label="Edit task sections" className="flex gap-[3px] p-[3px] bg-muted rounded-lg">
            <button role="tab" aria-selected={tab === "task"} disabled={launching}
              onClick={() => { setTab("task"); }} className={tabClass("task", false)}>Task</button>
            <button role="tab" aria-selected={tab === "log"} disabled={launching}
              onClick={() => { setTab("log"); }} className={tabClass("log", false)}>Log</button>
            <button role="tab" aria-selected={tab === "run"} disabled={launching}
              onClick={() => { setTab("run"); }} className={tabClass("run", true)}>▶ Run Claude</button>
          </div>
        </div>

        <div className="px-4 sm:px-6 pb-5 overflow-y-auto flex-1">
          {tab === "task" ? (
            <div role="tabpanel">
              <div className="flex flex-col sm:flex-row gap-3 mb-3">
                <div className="flex-1 min-w-0">
                  <label className="block text-xs text-muted-foreground mb-1">Board / Project</label>
                  <div className="flex gap-2">
                    {/* min-w-0: a <select> won't shrink below its widest option on its own, so a long board
                        name would push the Move button out of this row and over the Column select beside
                        it (same family as ebd9d75's shrink-0-sibling overlap). */}
                    <select className="flex-1 min-w-0 bg-background border border-border rounded px-3 py-2 h-[38px] text-foreground text-sm"
                      value={targetBoardId} onChange={(e) => { setTargetBoardId(e.target.value); }}>
                      {boards.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                    </select>
                    {targetBoardId !== board.id && (
                      <button onClick={() => { void handleMove(); }} disabled={moving || moveBlocked}
                        className="shrink-0 px-3 py-2 text-sm rounded border border-primary/60 text-primary hover:bg-primary/10 disabled:opacity-50">
                        {moving ? "Moving…" : "Move"}
                      </button>
                    )}
                    {targetBoardId !== board.id && moveBlocked && (
                      <span className="shrink-0 self-center text-xs text-muted-foreground">Save changes first</span>
                    )}
                  </div>
                </div>
                <div className="flex-1 min-w-0">
                  <label className="block text-xs text-muted-foreground mb-1">Column</label>
                  <select className="w-full bg-background border border-border rounded px-3 py-2 h-[38px] text-foreground text-sm"
                    value={status} onChange={(e) => { setStatus(e.target.value); }}>
                    {board.columns.map((col) => <option key={col.id} value={col.id}>{col.label}</option>)}
                  </select>
                </div>
              </div>
              {moveError !== null && <p className="text-xs text-destructive mb-3">{moveError}</p>}

              <label className="block text-xs text-muted-foreground mb-1">Title</label>
              <input className="w-full bg-background border border-border rounded px-3 py-2 text-foreground text-sm mb-3"
                value={title} onChange={(e) => { setTitle(e.target.value); }} />

              <label htmlFor="task-description" className="block text-xs text-muted-foreground mb-1">Description</label>
              {/* resize-none, not resize-y: the effect above owns the height and rewrites it on the next
                  keystroke, so a handle to drag would only promise a size that will not survive typing. */}
              <textarea id="task-description" ref={descRef} rows={DESC_MIN_ROWS}
                className="w-full bg-background border border-border rounded px-3 py-2 text-foreground text-sm mb-3 resize-none leading-5"
                value={description} onChange={(e) => { setDescription(e.target.value); }} />

              <label className="block text-xs text-muted-foreground mb-1">Priority</label>
              <div className="flex gap-2">
                {(["p0", "p1", "p2", "p3", null] as const).map((p) => (
                  <button key={String(p)} onClick={() => { setPriority(p); }}
                    className={`px-3 py-1 rounded text-xs font-mono ${priority === p ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                    {p === null ? "None" : p.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          ) : tab === "log" ? (
            <TaskLogTab boardId={board.id} taskId={task.id} logCount={task.logCount} lastLogAtMs={task.lastLogAtMs} />
          ) : (
            <div role="tabpanel">
              <SpawnFields form={spawn} hasSessions={task.sessions.length > 0} />
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2 px-4 sm:px-6 py-4 border-t border-border bg-card">
          {taskError !== null && <p className="text-xs text-destructive">{taskError}</p>}
          {tab === "run" && spawn.error !== null && <p className="text-xs text-destructive whitespace-pre-wrap">{spawn.error}</p>}
          {tab === "run" && description.trim() === "" && (
            <p className="text-xs text-warning">{EMPTY_DESCRIPTION_WARNING}</p>
          )}
          <div className={`flex justify-between items-center gap-3 ${fullScreen ? "flex-wrap" : ""}`}>
            {confirmDelete
              ? <div className="flex gap-2">
                  <span className="text-xs text-destructive self-center">Delete this task?</span>
                  <button onClick={() => { void handleDelete(); }} disabled={deleting || saving || moving || spawn.spawning}
                    className="px-3 py-1.5 bg-destructive text-destructive-foreground text-xs rounded disabled:opacity-50">
                    {deleting ? "Deleting…" : "Confirm"}
                  </button>
                  <button onClick={() => { setConfirmDelete(false); }} disabled={deleting}
                    className="px-3 py-1.5 text-xs text-muted-foreground disabled:opacity-50">Cancel</button>
                </div>
              : <button onClick={() => { setConfirmDelete(true); }} disabled={moving}
                  className="text-xs text-destructive hover:text-destructive/80 disabled:opacity-50">Delete task</button>
            }
            <div className={`flex gap-2 items-center ${fullScreen ? "ml-auto" : ""}`}>
              {tab === "task" && !dirty && <span className="text-xs text-muted-foreground">no changes</span>}
              <button onClick={onClose} disabled={saving || deleting || moving || spawn.spawning}
                className="px-4 py-2 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50">Cancel</button>
              {/* The log is append-only and written elsewhere: no action button on its tab. */}
              {tab === "task" && (
                <button onClick={() => { void handleSave(); }} disabled={!dirty || saving || deleting || moving || spawn.spawning}
                  className="px-4 py-2 bg-primary text-primary-foreground text-sm rounded hover:bg-primary/90 disabled:opacity-50">
                  {saving ? "Saving…" : "Save"}
                </button>
              )}
              {tab === "run" && (
                <div className={`flex rounded bg-success text-success-foreground ${launching || moving || !spawn.canSpawn ? "opacity-50" : ""}`}>
                  <button onClick={() => { void handleLaunch("open"); }} disabled={launching || moving || !spawn.canSpawn}
                    className="rounded-l px-4 py-2 text-sm enabled:hover:bg-black/10">
                    {saving ? "Saving…" : spawn.spawning ? "Starting…" : "Run Claude"}
                  </button>
                  {/* Own bubble, not a title attribute: the browser's tooltip waits a second and looks foreign. */}
                  <span className="relative group/bg">
                    <button onClick={() => { void handleLaunch("background"); }} disabled={launching || moving || !spawn.canSpawn}
                      aria-label="Run in background"
                      className="h-full rounded-r px-3 py-2 border-l border-success-foreground/25 enabled:hover:bg-black/10">
                      <svg viewBox="0 0 16 16" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                        <circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" />
                      </svg>
                    </button>
                    <span role="tooltip"
                      className="pointer-events-none absolute right-0 bottom-full mb-2 hidden group-hover/bg:block whitespace-nowrap rounded bg-foreground px-2.5 py-1.5 text-xs text-background shadow">
                      Run in background — no terminal
                      <span className="absolute right-3 top-full border-[5px] border-transparent border-t-foreground" aria-hidden="true" />
                    </span>
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
