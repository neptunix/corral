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

export function usePhoneNav(): PhoneNav {
  const [screen, setScreen] = useState<PhoneScreen>("recent");
  const [layers, setLayers] = useState<readonly Layer[]>([]);
  const layersRef = useRef<readonly Layer[]>([]);
  const guardRef = useRef<{ readonly allow: () => boolean; readonly depth: number } | null>(null);
  const rewound = useRef(false);

  const replace = useCallback((next: readonly Layer[]): void => {
    layersRef.current = next;
    if (guardRef.current !== null && guardRef.current.depth > next.length) guardRef.current = null;
    setLayers(next);
  }, []);

  useEffect(() => {
    function onPop(e: PopStateEvent): void {
      const target = depthOf(e.state);
      const current = layersRef.current.length;
      // Forward into a layer that is gone.
      if (target > current) { window.history.go(current - target); return; }
      if (target === current) return;
      const guard = guardRef.current;
      if (guard !== null && target < guard.depth && !guard.allow()) {
        for (let depth = target + 1; depth <= current; depth++) pushEntry(depth);
        return;
      }
      replace(layersRef.current.slice(0, target));
    }
    window.addEventListener("popstate", onPop);
    // A reload keeps our entries but not the layers; the ref stops StrictMode rewinding twice.
    if (!rewound.current) {
      rewound.current = true;
      const stale = depthOf(window.history.state);
      if (stale > 0) window.history.go(-stale);
    }
    return () => {
      window.removeEventListener("popstate", onPop);
      if (layersRef.current.length > 0) window.history.go(-layersRef.current.length);
    };
  }, [replace]);

  const push = useCallback((layer: Layer): void => {
    replace([...layersRef.current, layer]);
    pushEntry(layersRef.current.length);
  }, [replace]);

  const pop = useCallback((): void => {
    if (layersRef.current.length > 0) window.history.back();
  }, []);

  const go = useCallback((next: PhoneScreen): void => {
    const depth = layersRef.current.length;
    if (depth > 0) {
      replace([]);
      window.history.go(-depth);
    }
    setScreen(next);
  }, [replace]);

  const setGuard = useCallback((allow: (() => boolean) | null): void => {
    guardRef.current = allow === null ? null : { allow, depth: layersRef.current.length };
  }, []);

  return { screen, layers, go, push, pop, setGuard };
}
