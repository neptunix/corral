import type { VoiceFrame } from "@shared/voice-schema";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PlayerState } from "./player";
import { clearAll, finish, initialPlayer, mustStop, next, reconcile, startNow } from "./player";
import { api } from "../lib/api";

export interface PlayerHandle {
  readonly unlocked: boolean;
  unlock(): void;
  readonly playing: string | null;
  readonly queue: readonly string[];
  skip(): void;
  stopAll(): void;
  replay(id: string): void;
}

// May be empty before the browser has loaded its voices; then the default voice speaks.
function localVoice(): SpeechSynthesisVoice | undefined {
  if (typeof speechSynthesis === "undefined" || typeof speechSynthesis.getVoices !== "function") return undefined;
  return speechSynthesis.getVoices().find((v) => v.localService);
}

interface Run { readonly id: string }

export function usePlayer(frame: VoiceFrame | null): PlayerHandle {
  const [unlocked, setUnlocked] = useState(false);
  const [state, setState] = useState<PlayerState>(() => initialPlayer());
  const stateRef = useRef(state);
  const frameRef = useRef<VoiceFrame | null>(null);
  const run = useRef<Run | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);

  const commit = useCallback((fn: (s: PlayerState) => PlayerState): void => {
    stateRef.current = fn(stateRef.current);
    setState(stateRef.current);
  }, []);

  const stopOutput = useCallback((): void => {
    run.current = null;
    audio.current?.pause();
    audio.current = null;
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }, []);

  const start = useCallback((id: string): void => {
    const mine: Run = { id };
    run.current = mine;
    const done = (): void => {
      if (run.current !== mine) return;
      run.current = null;
      audio.current = null;
      commit(finish);
    };
    const hasAudio = frameRef.current?.entries.find((e) => e.id === id)?.hasAudio ?? false;
    if (hasAudio) {
      const a = new Audio(api.voice.clipUrl(id));
      audio.current = a;
      a.addEventListener("ended", done);
      a.addEventListener("error", done);
      a.play().catch(done);
      return;
    }
    api.voice.text(id).then((text) => {
      if (run.current !== mine) return;
      const u = new SpeechSynthesisUtterance(text);
      const local = localVoice();
      if (local !== undefined) u.voice = local;
      u.onend = done;
      u.onerror = done;
      speechSynthesis.speak(u);
    }).catch(done);
  }, [commit]);

  useEffect(() => {
    if (unlocked) return;
    const open = (): void => { setUnlocked(true); };
    // Capture: a target's stopPropagation (VoiceToggle's) must not hide the gesture.
    window.addEventListener("pointerdown", open, { once: true, capture: true });
    window.addEventListener("keydown", open, { once: true, capture: true });
    return () => {
      window.removeEventListener("pointerdown", open, { capture: true });
      window.removeEventListener("keydown", open, { capture: true });
    };
  }, [unlocked]);

  useEffect(() => {
    if (frame === null) return;
    frameRef.current = frame;
    if (mustStop(stateRef.current, frame)) {
      stopOutput();
      commit(finish);
    }
    commit((s) => reconcile(s, frame));
  }, [frame, commit, stopOutput]);

  useEffect(() => {
    if (state.playing === null) {
      if (!unlocked) return;
      const r = next(stateRef.current);
      if (r.play !== null) commit(() => r.state);
      return;
    }
    if (run.current?.id !== state.playing) start(state.playing);
  }, [state, unlocked, commit, start]);

  useEffect(() => stopOutput, [stopOutput]);

  const unlock = useCallback((): void => { setUnlocked(true); }, []);
  const skip = useCallback((): void => { stopOutput(); commit(finish); }, [stopOutput, commit]);
  const stopAll = useCallback((): void => { stopOutput(); commit(clearAll); }, [stopOutput, commit]);
  const replay = useCallback((id: string): void => {
    stopOutput();
    commit((s) => startNow(s, id));
  }, [stopOutput, commit]);

  const { playing, queue } = state;
  return useMemo(
    () => ({ unlocked, unlock, playing, queue, skip, stopAll, replay }),
    [unlocked, unlock, playing, queue, skip, stopAll, replay],
  );
}
