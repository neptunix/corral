import type { VoiceEntryMeta } from "@shared/voice-schema";

export interface VoiceClip {
  readonly audio: Buffer;
  readonly mime: string;
}

export interface VoiceEntry {
  readonly id: string;
  readonly sessionId: string;
  readonly name: string;
  readonly kind: VoiceEntryMeta["kind"];
  readonly createdAt: number;
  readonly controller: AbortController;
  state: VoiceEntryMeta["state"];
  note: string | null;
  text: string | null;
  clip: VoiceClip | null;
}

export interface VoiceHistory {
  add(init: { id: string; sessionId: string; name: string; kind: VoiceEntry["kind"]; note: string | null; createdAt: number }): VoiceEntry;
  find(id: string): VoiceEntry | undefined;
  all(): VoiceEntry[];
  ofSession(sessionId: string): VoiceEntry[];
  metas(): VoiceEntryMeta[];
  ready(entry: VoiceEntry, done: { text: string; note: string | null; clip: VoiceClip | null }): void;
  skip(entry: VoiceEntry, note: string): void;
}

export function createVoiceHistory(max: number, notify: () => void, scrub: (note: string) => string): VoiceHistory {
  const clean = (note: string | null): string | null => (note === null ? null : scrub(note));
  let entries: VoiceEntry[] = [];

  return {
    add(init) {
      const entry: VoiceEntry = { ...init, note: clean(init.note), controller: new AbortController(), state: "generating", text: null, clip: null };
      entries = [...entries, entry].slice(-max);
      notify();
      return entry;
    },
    find: (id) => entries.find((e) => e.id === id),
    all: () => [...entries],
    ofSession: (sessionId) => entries.filter((e) => e.sessionId === sessionId),
    metas: () => entries.map((e) => ({
      id: e.id, sessionId: e.sessionId, name: e.name, kind: e.kind, state: e.state,
      hasAudio: e.clip !== null, note: e.note, createdAt: e.createdAt,
    })),
    ready(entry, done) {
      entry.state = "ready";
      entry.text = done.text;
      entry.note = clean(done.note);
      entry.clip = done.clip;
      notify();
    },
    skip(entry, note) {
      entry.state = "skipped";
      entry.note = clean(note);
      entry.clip = null;
      entry.controller.abort();
      notify();
    },
  };
}
