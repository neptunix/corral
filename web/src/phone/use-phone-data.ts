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
  /** The shown data predates the current stream, or the stream is down. */
  readonly stale: boolean;
  readonly streamDown: boolean;
  readonly refresh: () => void;
}

interface Stamp {
  readonly seq: number; // a REST reply carries the seq of its request, so it loses to any later frame
  readonly epoch: number;
}

interface Slot<T> extends Stamp {
  readonly value: T;
}

interface Cache {
  readonly global: Slot<GlobalState> | null;
  readonly waiting: Slot<Record<string, number>> | null;
  readonly recent: Slot<readonly RecentCard[]> | null;
  readonly boards: Readonly<Record<string, Slot<BoardState | null>>>;
}

const EMPTY: Cache = { global: null, waiting: null, recent: null, boards: {} };
const NO_COUNTS: Readonly<Record<string, number>> = {};

function newer<T>(held: Slot<T> | null, value: T, stamp: Stamp): Slot<T> {
  return held !== null && held.seq > stamp.seq ? held : { ...stamp, value };
}

function withBoard(cache: Cache, id: string, value: BoardState | null, stamp: Stamp): Cache {
  return { ...cache, boards: { ...cache.boards, [id]: newer(cache.boards[id] ?? null, value, stamp) } };
}

function absorb(cache: Cache, data: GlobalState | BoardState, stamp: Stamp): Cache {
  const next: Cache = {
    ...cache,
    global: newer(cache.global, data, stamp),
    waiting: data.waitingByBoard === undefined ? cache.waiting : newer(cache.waiting, data.waitingByBoard, stamp),
    recent: data.recent === undefined ? cache.recent : newer(cache.recent, data.recent, stamp),
  };
  return "board" in data ? withBoard(next, data.board.id, data, stamp) : next;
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
  const [current, setCurrent] = useState({ url, epoch: 0 });
  if (current.url !== url) setCurrent({ url, epoch: current.epoch + 1 });
  const epochRef = useRef(current.epoch);
  epochRef.current = current.epoch;
  const boardRef = useRef(boardId);
  boardRef.current = boardId;
  const seq = useRef(0);
  const stamp = useCallback((): Stamp => ({ seq: ++seq.current, epoch: epochRef.current }), []);

  const [cache, setCache] = useState<Cache>(EMPTY);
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
    const at = stamp();
    const asked = boardRef.current;
    // A board-less frame on a board stream means the board no longer exists.
    const gone = asked !== null && !("board" in frame) && frame.recent === undefined ? asked : null;
    setCache((c) => {
      const next = absorb(c, frame, at);
      return gone === null ? next : withBoard(next, gone, null, at);
    });
    if (gone !== null && boardsRef.current.some((b) => b.id === gone)) loadBoards();
  }, [frame, stamp, loadBoards]);

  const seedRecent = useCallback((): void => {
    const at = stamp();
    api.recentState().then((s) => { setCache((c) => absorb(c, s, at)); }).catch(warnSeed);
  }, [stamp]);

  const seedBoard = useCallback((id: string): void => {
    const at = stamp();
    api.state(id)
      .then((s) => { const parsed = BoardStateSchema.parse(s); setCache((c) => absorb(c, parsed, at)); })
      .catch(warnSeed);
  }, [stamp]);

  useEffect(() => { loadBoards(); seedRecent(); }, [loadBoards, seedRecent]);
  useEffect(() => { if (boardId !== null) seedBoard(boardId); }, [boardId, seedBoard]);

  const refresh = useCallback((): void => {
    loadBoards();
    seedRecent();
    if (boardRef.current !== null) seedBoard(boardRef.current);
  }, [loadBoards, seedRecent, seedBoard]);

  const boardTasks = (id: string): BoardTasks => {
    const slot = cache.boards[id];
    const tasks = new Map((slot?.value?.tasks ?? []).map((t) => [t.id, t]));
    const { recent } = cache;
    if (recent !== null && (slot === undefined || recent.seq > slot.seq)) {
      for (const c of recent.value) if (c.boardId === id) tasks.set(c.task.id, c.task);
    }
    return { current: slot?.epoch === current.epoch, tasks: [...tasks.values()] };
  };

  const boardSlot = boardId === null ? null : cache.boards[boardId] ?? null;
  const shown = boardId === null ? cache.recent : boardSlot;
  return {
    boards, boardsLoaded, boardsError,
    recent: cache.recent?.value ?? null,
    boardState: boardSlot?.value ?? null,
    waitingByBoard: cache.waiting?.value ?? NO_COUNTS,
    global: cache.global?.value ?? null,
    boardTasks,
    stale: down || (shown !== null && shown.epoch < current.epoch),
    streamDown: down,
    refresh,
  };
}
