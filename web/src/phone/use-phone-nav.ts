import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";

export type PhoneScreen = "recent" | "board" | "new";

export interface OpenSession {
  readonly env: string;
  readonly paneId: string;
  readonly sessionId: string | null;
  readonly boardId: string | null;
  readonly taskId: string | null;
  readonly title: string;
  readonly awaitAgent: boolean;
}

export type Layer =
  | { readonly kind: "session"; readonly session: OpenSession }
  | { readonly kind: "card"; readonly boardId: string; readonly taskId: string }
  | {
    readonly kind: "restore"; readonly boardId: string; readonly taskId: string; readonly env: string;
    readonly paneId: string; readonly sessionId: string | null; readonly name: string; readonly title: string;
  }
  | { readonly kind: "boards" }
  // Draws nothing: its history entry gives a start in flight something to refuse Back on.
  | { readonly kind: "starting" }
  | { readonly kind: "more" }
  | { readonly kind: "unassigned" | "health" | "usage" | "settings" };

export interface PhoneNav {
  readonly screen: PhoneScreen;
  readonly layers: readonly Layer[];
  readonly go: (screen: PhoneScreen) => void;
  readonly push: (layer: Layer) => void;
  readonly pop: () => void;
  /** The top layer as of now, ahead of the next render. */
  readonly top: () => Layer | undefined;
  /** Keeps the history entry, so it needs no user gesture. */
  readonly replaceTop: (layer: Layer) => void;
  readonly drop: (kind: Layer["kind"]) => void;
  /** Closes this very layer, wherever it sits; a closed one is ignored. Asks no guard. */
  readonly remove: (layer: Layer) => void;
  /** Guards the top layer only; returning false refuses Back. */
  readonly setGuard: (guard: (() => boolean) | null) => void;
}

const EntrySchema = z.object({ corralDepth: z.number().int().positive() });

function depthOf(state: unknown): number {
  const entry = EntrySchema.safeParse(state);
  return entry.success ? entry.data.corralDepth : 0;
}

const pushEntry = (depth: number): void => { window.history.pushState({ corralDepth: depth }, ""); };

// A traversal the browser dropped fires no popstate.
const TRAVERSAL_TIMEOUT_MS = 1000;
// Past this, a popstate there is the user's.
const LATE_POPSTATE_MS = 5000;

interface Move {
  readonly to: number;
  readonly forward: boolean;
}

export function usePhoneNav(): PhoneNav {
  const [screen, setScreen] = useState<PhoneScreen>("recent");
  const [layers, setLayers] = useState<readonly Layer[]>([]);
  // The layers are the truth; browser history only follows them, one traversal at a time.
  const layersRef = useRef<readonly Layer[]>([]);
  const guardRef = useRef<{ readonly allow: () => boolean; readonly depth: number } | null>(null);
  const moveRef = useRef<Move | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The target of a traversal given up on, whose popstate may still arrive.
  const expiredRef = useRef<number | null>(null);
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const popped = useRef(false);
  const mounted = useRef(false);
  const attached = useRef(false);

  const replace = useCallback((next: readonly Layer[]): void => {
    layersRef.current = next;
    if (guardRef.current !== null && guardRef.current.depth > next.length) guardRef.current = null;
    setLayers(next);
  }, []);

  /** `restore` returns to entries that still lie ahead, instead of pushing new ones. */
  const converge = useCallback(function follow(restore = false): void {
    if (moveRef.current !== null) return;
    const have = depthOf(window.history.state);
    const want = layersRef.current.length;
    if (have === want) return;
    // Chrome skips entries added without a user gesture, so a refused Back goes forward.
    if (have < want && !restore) {
      for (let depth = have + 1; depth <= want; depth++) pushEntry(depth);
      return;
    }
    const move = { to: want, forward: have < want };
    moveRef.current = move;
    timer.current = setTimeout(() => {
      moveRef.current = null;
      expiredRef.current = move.to;
      clearTimeout(expiry.current);
      expiry.current = setTimeout(() => { expiredRef.current = null; }, LATE_POPSTATE_MS);
      if (!attached.current) return;
      // A lost traversal back is retried only for a new target, so it cannot loop.
      if (move.forward || layersRef.current.length !== move.to) follow();
    }, TRAVERSAL_TIMEOUT_MS);
    window.history.go(want - have);
  }, []);

  useEffect(() => {
    function onPop(e: PopStateEvent): void {
      const move = moveRef.current;
      const landed = depthOf(e.state);
      if (landed === expiredRef.current && move?.to !== landed) {
        expiredRef.current = null;
        if (move === null) converge();
        return;
      }
      moveRef.current = null;
      clearTimeout(timer.current);
      // Shallower than anything we asked for: the user's Back.
      if ((move === null || landed < move.to) && landed < layersRef.current.length) {
        const guard = guardRef.current;
        if (guard !== null && landed < guard.depth && !guard.allow()) { converge(true); return; }
        replace(layersRef.current.slice(0, landed));
      }
      converge();
    }
    window.addEventListener("popstate", onPop);
    attached.current = true;
    // A reload keeps our entries but not the layers.
    if (!mounted.current) {
      mounted.current = true;
      converge();
    }
    return () => {
      window.removeEventListener("popstate", onPop);
      attached.current = false;
      const depth = depthOf(window.history.state);
      if (layersRef.current.length > 0 && depth > 0) window.history.go(-depth);
    };
  }, [converge, replace]);

  useEffect(() => { popped.current = false; }, [layers]);

  const change = useCallback((next: readonly Layer[]): void => {
    popped.current = false;
    replace(next);
    converge();
  }, [converge, replace]);

  const push = useCallback((layer: Layer): void => { change([...layersRef.current, layer]); }, [change]);

  const go = useCallback((next: PhoneScreen): void => {
    setScreen(next);
    if (layersRef.current.length > 0) change([]);
  }, [change]);

  const pop = useCallback((): void => {
    // Two closers firing before a render mean the same layer.
    const depth = layersRef.current.length;
    if (popped.current || depth === 0) return;
    const guard = guardRef.current;
    if (guard !== null && depth <= guard.depth && !guard.allow()) return;
    change(layersRef.current.slice(0, -1));
    popped.current = true;
  }, [change]);

  const setGuard = useCallback((allow: (() => boolean) | null): void => {
    guardRef.current = allow === null ? null : { allow, depth: layersRef.current.length };
  }, []);

  const top = useCallback((): Layer | undefined => layersRef.current.at(-1), []);
  const replaceTop = useCallback((layer: Layer): void => { change([...layersRef.current.slice(0, -1), layer]); }, [change]);
  const drop = useCallback((kind: Layer["kind"]): void => {
    if (layersRef.current.some((l) => l.kind === kind)) change(layersRef.current.filter((l) => l.kind !== kind));
  }, [change]);

  const remove = useCallback((layer: Layer): void => {
    const at = layersRef.current.indexOf(layer);
    if (at === -1) return;
    const guard = guardRef.current;
    if (guard !== null && guard.depth > at) {
      guardRef.current = guard.depth === at + 1 ? null : { ...guard, depth: guard.depth - 1 };
    }
    change(layersRef.current.filter((_, i) => i !== at));
  }, [change]);

  return { screen, layers, go, push, pop, top, replaceTop, drop, remove, setGuard };
}
