import type { VoiceFrame } from "@shared/voice-schema";
import { emptyVoiceFrame } from "@shared/voice-schema";
import { createContext, useContext, useMemo, type JSX, type ReactNode } from "react";

import type { PlayerHandle } from "./usePlayer";
import { usePlayer } from "./usePlayer";

export interface VoiceValue {
  readonly frame: VoiceFrame;
  readonly player: PlayerHandle;
}

const EMPTY: VoiceFrame = emptyVoiceFrame();
const noop = (): void => undefined;
// Inert default: components mounted without the provider (unit tests) still render.
const INERT: VoiceValue = {
  frame: EMPTY,
  player: { unlocked: true, unlock: noop, playing: null, queue: [], skip: noop, stopAll: noop, replay: noop },
};

export const VoiceContext = createContext<VoiceValue>(INERT);

export function VoiceProvider({ frame, children }: { readonly frame: VoiceFrame | null; readonly children: ReactNode }): JSX.Element {
  const player = usePlayer(frame);
  const value = useMemo<VoiceValue>(() => ({ frame: frame ?? EMPTY, player }), [frame, player]);
  return <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>;
}

export function useVoice(): VoiceValue {
  return useContext(VoiceContext);
}
