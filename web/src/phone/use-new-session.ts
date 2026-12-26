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

interface CardText {
  readonly title: string;
  readonly description: string;
}

/** The message a new session is sent in place of a start command. */
export function taskBrief({ title, description }: CardText): string {
  return description.trim() === "" ? title.trim() : `${title.trim()}\n\n${description}`;
}

async function readCard(boardId: string, taskId: string) {
  const state = BoardStateSchema.parse(await api.state(boardId));
  return state.tasks.find((t) => t.id === taskId);
}

async function requireCard(boardId: string, taskId: string) {
  const card = await readCard(boardId, taskId);
  if (card === undefined) throw new ApiError(GONE, "not_found");
  return card;
}

export interface NewSession {
  readonly draft: NewForm;
  readonly busy: boolean;
  readonly error: string | null;
  /** Started while the operator was elsewhere, so no terminal opened by itself. */
  readonly started: OpenSession | null;
  readonly edit: (patch: Partial<Pick<NewForm, "title" | "description" | "boardId" | "command">>) => void;
  /** Takes the card's current text for the fields not edited here. */
  readonly refreshCard: () => void;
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
  const starts = useRef(0);
  // A reload forgets the failure, not that a reply is owed.
  const [error, setError] = useState<string | null>(() => (draft.pending === null ? null : LOST[draft.pending]));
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

  // The next card starts on the same board.
  const clear = useCallback((): void => {
    clearNewForm();
    draftRef.current = { ...EMPTY_NEW_FORM, boardId: draftRef.current.boardId };
    setDraft(draftRef.current);
    setError(null);
  }, []);

  const adopt = useCallback((card: CardText): void => {
    const { title, description, saved } = draftRef.current;
    if (saved === null) return;
    const ownTitle = title.trim() !== saved.title;
    const ownDescription = description !== saved.description;
    save({
      title: ownTitle ? title : card.title,
      description: ownDescription ? description : card.description,
      saved: {
        title: ownTitle ? saved.title : card.title.trim(),
        description: ownDescription ? saved.description : card.description,
      },
    });
  }, [save]);

  const refreshCard = useCallback((): void => {
    const { boardId, createdTaskId } = draftRef.current;
    if (boardId === null || createdTaskId === null || busyRef.current) return;
    const asked = starts.current;
    readCard(boardId, createdTaskId)
      .then((card) => {
        // A start or Start over since the request makes the reply stale.
        if (card !== undefined && asked === starts.current && draftRef.current.createdTaskId === createdTaskId) adopt(card);
      })
      .catch((err: unknown) => {
        console.warn("[corral] card read failed; the retry reads it again", err instanceof Error ? err.message : String(err));
      });
  }, [adopt]);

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
    starts.current += 1;
    setBusy(true);
    setError(null);
    setStarted(null);
    hold();
    let lost: string = LOST.create;
    const written = (): CardText => ({ title: draftRef.current.title.trim(), description: draftRef.current.description });
    try {
      let taskId = draftRef.current.createdTaskId;
      if (taskId === null) {
        const text = written();
        save({ pending: "create" });
        taskId = (await api.tasks.create(boardId, text)).id;
        save({ boardId, createdTaskId: taskId, saved: text, pending: null });
      } else {
        lost = LOST.card;
        let card = await requireCard(boardId, taskId);
        adopt(card);
        const text = written();
        const { saved } = draftRef.current;
        const patch = {
          ...(text.title === saved?.title ? {} : { title: text.title }),
          ...(text.description === saved?.description ? {} : { description: text.description }),
        };
        if (Object.keys(patch).length > 0) {
          await api.tasks.update(boardId, taskId, patch);
          save({ saved: text });
          // A session may have appeared while the card was being saved.
          card = await requireCard(boardId, taskId);
        }
        const live = card.sessions.filter(isLiveLink).at(-1);
        if (live !== undefined) return live;
      }
      lost = LOST.spawn;
      save({ pending: "spawn" });
      return await api.tasks.spawn(boardId, taskId, body.brief === undefined ? body : { ...body, brief: taskBrief(written()) });
    } catch (err) {
      // No code means the answer is not corral's own.
      const refused = err instanceof ApiError && err.code !== null ? err : null;
      // Refusing a read or an update says nothing about an earlier spawn.
      if (refused !== null && lost !== LOST.card) save({ pending: null });
      const failure = refused === null ? lost
        : refused.code === "not_found" && draftRef.current.createdTaskId !== null ? GONE : refused.message;
      const owed = lost === LOST.card && draftRef.current.pending === "spawn";
      setError(owed ? `${failure}\n${LOST.spawn}` : failure);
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
    draft, busy, error, started, run, opened, hold, refreshCard,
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
