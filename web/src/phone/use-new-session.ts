import { BoardStateSchema, type SessionLink } from "@shared/board-schema";
import { useCallback, useEffect, useRef, useState } from "react";

import type { OpenSession, PhoneNav } from "./use-phone-nav";
import { api, ApiError, type SpawnRequestBody } from "../lib/api";
import { EMPTY_NEW_FORM, clearNewForm, readNewForm, writeNewForm, type NewForm } from "../lib/new-form-store";
import { isLiveLink } from "../lib/session-state";

const LOST = {
  create: "No reply from the server. The card may already exist — check the board before you tap Start again.",
  card: "No reply from the server. Nothing new was started.",
  spawn: "No reply from the server. A session may still be starting — wait a moment before you tap Start again.",
} as const;
const GONE = "This card is no longer on this board. Tap Start over to make a new one.";

export interface NewSession {
  readonly draft: NewForm;
  readonly busy: boolean;
  readonly error: string | null;
  /** Started while the operator was elsewhere, so no terminal opened by itself. */
  readonly started: OpenSession | null;
  readonly edit: (patch: Partial<Pick<NewForm, "title" | "description" | "boardId">>) => void;
  readonly startOver: () => void;
  /** Creates or updates the card, then returns its live session or a new one. */
  readonly run: (boardId: string, body: SpawnRequestBody) => Promise<SessionLink>;
  readonly opened: (link: SessionLink) => void;
  readonly openStarted: () => void;
  /** Makes Back do nothing while a start is in flight. */
  readonly hold: () => void;
}

/** Lives above the New screen, so a start outlasts a tab switch. */
export function useNewSession({ top, push, replaceTop, drop, setGuard }: PhoneNav): NewSession {
  const [draft, setDraft] = useState(readNewForm);
  const draftRef = useRef(draft);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<OpenSession | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Written at once: a reload or a remount must find the card id.
  const save = useCallback((patch: Partial<NewForm>): void => {
    draftRef.current = { ...draftRef.current, ...patch };
    writeNewForm(draftRef.current);
    setDraft(draftRef.current);
  }, []);

  const clear = useCallback((): void => {
    clearNewForm();
    draftRef.current = EMPTY_NEW_FORM;
    setDraft(EMPTY_NEW_FORM);
    setError(null);
  }, []);

  const hold = useCallback((): void => {
    if (!busyRef.current || top()?.kind === "starting") return;
    push({ kind: "starting" });
    setGuard(() => !busyRef.current);
  }, [top, push, setGuard]);

  const release = useCallback((): void => {
    busyRef.current = false;
    setBusy(false);
  }, []);

  async function run(boardId: string, body: SpawnRequestBody): Promise<SessionLink> {
    if (busyRef.current) throw new Error("A start is already in flight.");
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setStarted(null);
    hold();
    let lost: string = LOST.create;
    const { title, description, createdTaskId, saved } = draftRef.current;
    const text = { title: title.trim(), description };
    try {
      let taskId = createdTaskId;
      if (taskId === null) {
        taskId = (await api.tasks.create(boardId, text)).id;
        save({ boardId, createdTaskId: taskId, saved: text });
      } else {
        lost = LOST.card;
        const patch = {
          ...(text.title === saved?.title ? {} : { title: text.title }),
          ...(text.description === saved?.description ? {} : { description: text.description }),
        };
        if (Object.keys(patch).length > 0) {
          await api.tasks.update(boardId, taskId, patch);
          save({ saved: text });
        }
        const state = BoardStateSchema.parse(await api.state(boardId));
        const card = state.tasks.find((t) => t.id === taskId);
        if (card === undefined) throw new ApiError(GONE, "not_found");
        const live = card.sessions.filter(isLiveLink).at(-1);
        if (live !== undefined) return live;
      }
      lost = LOST.spawn;
      return await api.tasks.spawn(boardId, taskId, body);
    } catch (err) {
      // No code means the answer is not corral's own.
      if (!(err instanceof ApiError) || err.code === null) setError(lost);
      else setError(err.code === "not_found" && draftRef.current.createdTaskId !== null ? GONE : err.message);
      release();
      if (mounted.current) drop("starting");
      throw err;
    }
  }

  function opened(link: SessionLink): void {
    const { boardId, createdTaskId, title } = draftRef.current;
    const session: OpenSession = {
      env: link.env, paneId: link.paneId, sessionId: link.sessionId,
      boardId, taskId: createdTaskId, title: title.trim(), awaitAgent: true,
    };
    release();
    clear();
    if (!mounted.current) return;
    // Anything opened since the tap stays on top.
    if (top()?.kind === "starting") replaceTop({ kind: "session", session });
    else { drop("starting"); setStarted(session); }
  }

  return {
    draft, busy, error, started, run, opened, hold,
    edit: save,
    startOver: () => {
      clear();
      setStarted(null);
    },
    openStarted: () => {
      if (started === null) return;
      push({ kind: "session", session: started });
      setStarted(null);
    },
  };
}
