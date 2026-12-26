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
  | { readonly kind: "more" }
  | { readonly kind: "unassigned" | "health" | "usage" | "settings" };

export interface PhoneNav {
  readonly screen: PhoneScreen;
  readonly layers: readonly Layer[];
  readonly go: (screen: PhoneScreen) => void;
  readonly push: (layer: Layer) => void;
  readonly pop: () => void;
  /** Guards the top layer only; returning false refuses Back. */
  readonly setGuard: (guard: (() => boolean) | null) => void;
}

const EntrySchema = z.object({ corralDepth: z.number().int().positive() });

function depthOf(state: unknown): number {
  const entry = EntrySchema.safeParse(state);
  return entry.success ? entry.data.corralDepth : 0;
}

const pushEntry = (depth: number): void => { window.history.pushState({ corralDepth: depth }, ""); };

type Deferred = { readonly push: Layer } | { readonly go: PhoneScreen };

export function usePhoneNav(): PhoneNav {
  const [screen, setScreen] = useState<PhoneScreen>("recent");
  const [layers, setLayers] = useState<readonly Layer[]>([]);
  const layersRef = useRef<readonly Layer[]>([]);
  const guardRef = useRef<{ readonly allow: () => boolean; readonly depth: number } | null>(null);
  // History traversals are async: until ours lands, later moves wait in the queue.
  const travelling = useRef(false);
  const queue = useRef<Deferred[]>([]);
  const mounted = useRef(false);

  const replace = useCallback((next: readonly Layer[]): void => {
    layersRef.current = next;
    if (guardRef.current !== null && guardRef.current.depth > next.length) guardRef.current = null;
    setLayers(next);
  }, []);

  const traverse = useCallback((delta: number): void => {
    travelling.current = true;
    window.history.go(delta);
  }, []);

  const apply = useCallback((move: Deferred): void => {
    if ("push" in move) {
      replace([...layersRef.current, move.push]);
      pushEntry(layersRef.current.length);
      return;
    }
    const depth = layersRef.current.length;
    setScreen(move.go);
    if (depth === 0) return;
    replace([]);
    traverse(-depth);
  }, [replace, traverse]);

  const request = useCallback((move: Deferred): void => {
    if (travelling.current) queue.current.push(move);
    else apply(move);
  }, [apply]);

  useEffect(() => {
    function flush(): void {
      while (!travelling.current) {
        const move = queue.current.shift();
        if (move === undefined) return;
        apply(move);
      }
    }
    function onPop(e: PopStateEvent): void {
      travelling.current = false;
      const target = depthOf(e.state);
      const current = layersRef.current.length;
      // Forward into a layer that is gone.
      if (target > current) { traverse(current - target); return; }
      if (target < current) {
        const guard = guardRef.current;
        if (guard !== null && target < guard.depth && !guard.allow()) {
          queue.current = [];
          // Forward, not pushState: Chrome skips entries added without a user gesture.
          traverse(current - target);
          return;
        }
        replace(layersRef.current.slice(0, target));
      }
      flush();
    }
    window.addEventListener("popstate", onPop);
    // A reload keeps our entries but not the layers; the ref stops StrictMode rewinding twice.
    if (!mounted.current) {
      mounted.current = true;
      const stale = depthOf(window.history.state);
      if (stale > 0) traverse(-stale);
    }
    return () => {
      window.removeEventListener("popstate", onPop);
      if (layersRef.current.length > 0) window.history.go(-layersRef.current.length);
    };
  }, [apply, replace, traverse]);

  const push = useCallback((layer: Layer): void => { request({ push: layer }); }, [request]);
  const go = useCallback((next: PhoneScreen): void => { request({ go: next }); }, [request]);

  const pop = useCallback((): void => {
    // A pop while travelling cancels a waiting push, else it repeats the pop already in flight.
    if (travelling.current) { queue.current.pop(); return; }
    if (layersRef.current.length > 0) traverse(-1);
  }, [traverse]);

  const setGuard = useCallback((allow: (() => boolean) | null): void => {
    guardRef.current = allow === null ? null : { allow, depth: layersRef.current.length };
  }, []);

  return { screen, layers, go, push, pop, setGuard };
}
