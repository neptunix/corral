import {
  BoardStateSchema, StreamFrameSchema,
  type BoardFrame, type BoardState, type EnrichedTask, type GlobalState, type RecentCard,
} from "@shared/board-schema";
import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../lib/api";
import { useEventSource } from "../useEventSource";

export interface BoardTasks {
  /** The current stream has delivered this board, so a task missing here is really gone. */
  readonly current: boolean;
  /** Current, and delivered since the phone last woke. */
  readonly fresh: boolean;
  readonly tasks: readonly EnrichedTask[];
}

export interface PhoneData {
  readonly boards: readonly BoardFrame[];
  readonly boardsLoaded: boolean;
  readonly boardsError: string | null;
  readonly recent: readonly RecentCard[] | null;
  readonly boardState: BoardState | null;
  /** A board's tasks, each from whichever of the board's data and Recent is newer. */
  readonly boardTasks: (boardId: string) => BoardTasks;
  readonly waitingByBoard: Readonly<Record<string, number>>;
  readonly global: GlobalState | null;
  /** `global` arrived since the phone last woke. */
  readonly globalFresh: boolean;
  readonly streamDown: boolean;
  readonly refresh: () => void;
}

interface Slot<T> {
  readonly seq: number; // a REST reply carries the seq of its request, so it loses to any later frame
  readonly value: T;
}

interface BoardSlot extends Slot<BoardState | null> {
  readonly id: string;
  /** Arrived since the stream was last switched. */
  readonly current: boolean;
}

interface Cache {
  readonly global: Slot<GlobalState> | null;
  readonly waiting: Slot<Record<string, number>> | null;
  readonly recent: Slot<readonly RecentCard[]> | null;
  /** The last board asked for. */
  readonly board: BoardSlot | null;
}

const EMPTY: Cache = { global: null, waiting: null, recent: null, board: null };
const NO_COUNTS: Readonly<Record<string, number>> = {};

function newer<T>(held: Slot<T> | null, value: T, seq: number): Slot<T> {
  return held !== null && held.seq > seq ? held : { seq, value };
}

function withBoard(cache: Cache, id: string, value: BoardState | null, seq: number): Cache {
  const { board } = cache;
  return board !== null && board.id === id && board.seq > seq ? cache : { ...cache, board: { id, value, seq, current: true } };
}

function absorb(cache: Cache, data: GlobalState | BoardState, seq: number): Cache {
  const next: Cache = {
    ...cache,
    global: newer(cache.global, data, seq),
    waiting: data.waitingByBoard === undefined ? cache.waiting : newer(cache.waiting, data.waitingByBoard, seq),
    recent: data.recent === undefined ? cache.recent : newer(cache.recent, data.recent, seq),
  };
  return "board" in data ? withBoard(next, data.board.id, data, seq) : next;
}

const warnSeed = (err: unknown): void => {
  console.warn("[corral] seed fetch failed; this screen now depends on SSE alone", err);
};

export function usePhoneData(boardId: string | null): PhoneData {
  const url = boardId === null ? "/api/stream?view=recent" : `/api/stream?view=recent&board=${boardId}`;
  // Latched: useEventSource forgets an outage on every URL change.
  const [down, setDown] = useState(false);
  const recovered = useCallback((): void => { setDown(false); }, []);
  const { frame, streamDown } = useEventSource(url, StreamFrameSchema, undefined, recovered);
  if (streamDown && !down) setDown(true);
  const boardRef = useRef(boardId);
  boardRef.current = boardId;
  const seq = useRef(0);

  const [cache, setCache] = useState<Cache>(EMPTY);
  const [streamed, setStreamed] = useState(url);
  if (streamed !== url) {
    setStreamed(url);
    setCache((c) => (c.board === null ? c : { ...c, board: { ...c.board, current: false } }));
  }
  const [boards, setBoards] = useState<readonly BoardFrame[]>([]);
  const [boardsLoaded, setBoardsLoaded] = useState(false);
  const [boardsError, setBoardsError] = useState<string | null>(null);
  const boardsRef = useRef(boards);
  boardsRef.current = boards;

  const loadBoards = useCallback((): void => {
    setBoardsLoaded(false);
    setBoardsError(null);
    api.boards.list()
      .then(setBoards)
      .catch((err: unknown) => { setBoardsError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { setBoardsLoaded(true); });
  }, []);

  useEffect(() => {
    if (frame === null) return;
    setDown(false);
    const at = ++seq.current;
    const asked = boardRef.current;
    // A board-less frame on a board stream means the board no longer exists.
    const gone = asked !== null && !("board" in frame) && frame.recent === undefined ? asked : null;
    setCache((c) => {
      const next = absorb(c, frame, at);
      return gone === null ? next : withBoard(next, gone, null, at);
    });
    if (gone !== null && boardsRef.current.some((b) => b.id === gone)) loadBoards();
  }, [frame, loadBoards]);

  const seedRecent = useCallback((): void => {
    const at = ++seq.current;
    api.recentState().then((s) => { setCache((c) => absorb(c, s, at)); }).catch(warnSeed);
  }, []);

  const seedBoard = useCallback((id: string): void => {
    const at = ++seq.current;
    api.state(id)
      .then((s) => {
        const parsed = BoardStateSchema.parse(s);
        // A reply for the board shown before would replace this one's data.
        if (boardRef.current === id) setCache((c) => absorb(c, parsed, at));
      })
      .catch(warnSeed);
  }, []);

  // Data held through a sleep can be hours old, and the stream takes a while to notice.
  const [wokeAt, setWokeAt] = useState(0);
  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState !== "visible") return;
      setWokeAt(++seq.current);
      seedRecent();
      if (boardRef.current !== null) seedBoard(boardRef.current);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { document.removeEventListener("visibilitychange", onVisibility); };
  }, [seedRecent, seedBoard]);

  useEffect(() => { loadBoards(); seedRecent(); }, [loadBoards, seedRecent]);
  useEffect(() => { if (boardId !== null) seedBoard(boardId); }, [boardId, seedBoard]);

  const refresh = useCallback((): void => {
    loadBoards();
    seedRecent();
    if (boardRef.current !== null) seedBoard(boardRef.current);
  }, [loadBoards, seedRecent, seedBoard]);

  const boardTasks = (id: string): BoardTasks => {
    const held = cache.board?.id === id ? cache.board : null;
    const tasks = new Map((held?.value?.tasks ?? []).map((t) => [t.id, t]));
    const { recent } = cache;
    if (recent !== null && (held === null || recent.seq > held.seq)) {
      for (const c of recent.value) if (c.boardId === id) tasks.set(c.task.id, c.task);
    }
    const current = held?.current === true;
    return { current, fresh: current && held.seq > wokeAt, tasks: [...tasks.values()] };
  };

  return {
    boards, boardsLoaded, boardsError,
    recent: cache.recent?.value ?? null,
    boardState: cache.board !== null && cache.board.id === boardId ? cache.board.value : null,
    waitingByBoard: cache.waiting?.value ?? NO_COUNTS,
    global: cache.global?.value ?? null,
    globalFresh: (cache.global?.seq ?? 0) > wokeAt,
    boardTasks,
    streamDown: down,
    refresh,
  };
}
