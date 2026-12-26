import type { SessionLink } from "@shared/board-schema";
import { useCallback, useEffect, useRef, useState } from "react";

import type { OpenSession, PhoneNav } from "./use-phone-nav";
import { api, ApiError, type SpawnRequestBody } from "../lib/api";
import { EMPTY_NEW_FORM, clearNewForm, readNewForm, writeNewForm, type NewForm } from "../lib/new-form-store";

interface CardText {
  readonly title: string;
  readonly description: string;
}

/** The message a new session is sent in place of a start command. */
export function taskBrief({ title, description }: CardText): string {
  return description.trim() === "" ? title.trim() : `${title.trim()}\n\n${description}`;
}

interface Card {
  readonly boardId: string;
  readonly taskId: string;
}

export interface NewSession {
  readonly draft: NewForm;
  /** Made by a start that then failed; the next one reuses it. */
  readonly card: Card | null;
  readonly busy: boolean;
  readonly error: string | null;
  /** Started while the operator was elsewhere, so no terminal opened by itself. */
  readonly started: OpenSession | null;
  readonly edit: (patch: Partial<Pick<NewForm, "title" | "description" | "boardId" | "command">>) => void;
  /** Creates or updates the card, then starts a session on it. */
  readonly run: (boardId: string, body: SpawnRequestBody) => Promise<SessionLink>;
  readonly opened: (link: SessionLink) => void;
  readonly openStarted: () => void;
  /** Hands the failed start's card over: New empties and the card opens. */
  readonly openCard: (card: Card) => void;
  /** Makes Back do nothing while a start is in flight. */
  readonly hold: () => void;
}

/** Lives above the New screen, so a start outlasts a tab switch. */
export function useNewSession({ top, push, replaceTop, drop, setGuard }: PhoneNav): NewSession {
  const [draft, setDraft] = useState(readNewForm);
  const draftRef = useRef(draft);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [card, setCard] = useState<Card | null>(null);
  const cardRef = useRef(card);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<OpenSession | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Written at once, for a reload.
  const save = useCallback((patch: Partial<NewForm>): void => {
    draftRef.current = { ...draftRef.current, ...patch };
    writeNewForm(draftRef.current);
    setDraft(draftRef.current);
  }, []);

  const keep = useCallback((next: Card | null): void => {
    cardRef.current = next;
    setCard(next);
  }, []);

  // The next card starts on the same board.
  const clear = useCallback((): void => {
    clearNewForm();
    draftRef.current = { ...EMPTY_NEW_FORM, boardId: draftRef.current.boardId };
    setDraft(draftRef.current);
    keep(null);
    setError(null);
  }, [keep]);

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
    const text: CardText = { title: draftRef.current.title.trim(), description: draftRef.current.description };
    try {
      let taskId = cardRef.current?.boardId === boardId ? cardRef.current.taskId : null;
      if (taskId === null) {
        taskId = (await api.tasks.create(boardId, text)).id;
        save({ boardId });
        keep({ boardId, taskId });
      } else {
        await api.tasks.update(boardId, taskId, text).catch((err: unknown) => {
          // Deleted meanwhile: the next start makes a new one.
          if (err instanceof ApiError && err.code === "not_found") keep(null);
          throw err;
        });
      }
      return await api.tasks.spawn(boardId, taskId, body);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      release();
      if (mounted.current) drop("starting");
      throw err;
    }
  }

  function opened(link: SessionLink): void {
    const { title } = draftRef.current;
    const session: OpenSession = {
      env: link.env, paneId: link.paneId, sessionId: link.sessionId,
      boardId: cardRef.current?.boardId ?? null, taskId: cardRef.current?.taskId ?? null, title: title.trim(), awaitAgent: true,
    };
    release();
    clear();
    if (!mounted.current) return;
    // Anything opened since the tap stays on top.
    if (top()?.kind === "starting") replaceTop({ kind: "session", session });
    else { drop("starting"); setStarted(session); }
  }

  return {
    draft, card, busy, error, started, run, opened, hold,
    edit: save,
    // It may be run from there, so a later start must not reuse it.
    openCard: (opened) => {
      clear();
      push({ kind: "card", ...opened });
    },
    openStarted: () => {
      if (started === null) return;
      push({ kind: "session", session: started });
      setStarted(null);
    },
  };
}
