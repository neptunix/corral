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

const sameQueue = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);
const sameSeen = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((id) => b.has(id));

// Returns `s` itself when nothing changed, so React bails out of the state update.
function settle(s: PlayerState, queue: readonly string[], seen: ReadonlySet<string>, enabled: boolean): PlayerState {
  if (s.enabled === enabled && sameQueue(s.queue, queue) && sameSeen(s.seen, seen)) return s;
  return { ...s, queue: sameQueue(s.queue, queue) ? s.queue : queue, seen, enabled };
}

export function reconcile(s: PlayerState, frame: VoiceFrame): PlayerState {
  const inFrame = new Set(frame.entries.map((e) => e.id));
  const sessions = new Set(frame.sessions);
  const seen = new Set([...s.seen].filter((id) => inFrame.has(id)));
  if (!frame.enabled) return settle(s, [], seen, false);

  // Backlog = entries already ready at the off->on edge; generating ones cannot predate it.
  if (!s.enabled) {
    for (const e of frame.entries) if (e.state === "ready") seen.add(e.id);
    return settle(s, [], seen, true);
  }

  const stillReady = new Set(
    frame.entries.filter((e) => e.state === "ready" && sessions.has(e.sessionId)).map((e) => e.id),
  );
  const fresh = frame.entries
    .filter((e) => e.state === "ready" && sessions.has(e.sessionId) && !seen.has(e.id))
    .sort((a, b) => a.createdAt - b.createdAt);
  // Ready while its session is off is backlog too: mark it seen so re-enabling the session stays silent.
  for (const e of frame.entries) if (e.state === "ready") seen.add(e.id);
  const queue = [...s.queue.filter((id) => stillReady.has(id)), ...fresh.map((e) => e.id)];
  return settle(s, queue, seen, true);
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
