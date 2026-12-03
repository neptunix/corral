import type { VoiceFrame } from "@shared/voice-schema";

export interface PlayerState {
  readonly queue: readonly string[];
  readonly playing: string | null;
  readonly seen: ReadonlySet<string>;
  readonly enabled: boolean;
}

export function initialPlayer(): PlayerState {
  return { queue: [], playing: null, seen: new Set(), enabled: false };
}

export function reconcile(s: PlayerState, frame: VoiceFrame): PlayerState {
  const inFrame = new Set(frame.entries.map((e) => e.id));
  const sessions = new Set(frame.sessions);
  const seen = new Set([...s.seen].filter((id) => inFrame.has(id)));
  if (!frame.enabled) return { ...s, queue: [], seen, enabled: false };

  // Backlog = entries already ready at the off->on edge; generating ones cannot predate it.
  if (!s.enabled) {
    for (const e of frame.entries) if (e.state === "ready") seen.add(e.id);
    return { ...s, queue: [], seen, enabled: true };
  }

  const stillReady = new Set(
    frame.entries.filter((e) => e.state === "ready" && sessions.has(e.sessionId)).map((e) => e.id),
  );
  const fresh = frame.entries
    .filter((e) => e.state === "ready" && sessions.has(e.sessionId) && !seen.has(e.id))
    .sort((a, b) => a.createdAt - b.createdAt);
  for (const e of fresh) seen.add(e.id);
  const queue = [...s.queue.filter((id) => stillReady.has(id)), ...fresh.map((e) => e.id)];
  return { ...s, queue, seen, enabled: true };
}

export function next(s: PlayerState): { state: PlayerState; play: string | null } {
  const [head, ...rest] = s.queue;
  if (s.playing !== null || head === undefined) return { state: s, play: null };
  return { state: { ...s, queue: rest, playing: head }, play: head };
}

export function mustStop(s: PlayerState, frame: VoiceFrame): boolean {
  if (s.playing === null) return false;
  if (!frame.enabled) return true;
  const e = frame.entries.find((x) => x.id === s.playing);
  return e !== undefined && !frame.sessions.includes(e.sessionId);
}

export function finish(s: PlayerState): PlayerState {
  return { ...s, playing: null };
}

export function clearAll(s: PlayerState): PlayerState {
  return { ...s, queue: [], playing: null };
}

export function startNow(s: PlayerState, id: string): PlayerState {
  return { ...s, queue: s.queue.filter((q) => q !== id), playing: id };
}
