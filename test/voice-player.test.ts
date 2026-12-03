import type { VoiceEntryMeta, VoiceFrame } from "@shared/voice-schema";
import { emptyVoiceFrame } from "@shared/voice-schema";
import { describe, expect, it } from "vitest";

import type { PlayerState } from "../web/src/voice/player";
import { clearAll, finish, initialPlayer, mustStop, next, reconcile, startNow } from "../web/src/voice/player";

const entry = (id: string, over: Partial<VoiceEntryMeta> = {}): VoiceEntryMeta => ({
  id, sessionId: "s1", name: "n", kind: "finished", state: "ready", hasAudio: true, note: null, createdAt: 100, ...over,
});
const frame = (entries: VoiceEntryMeta[], over: Partial<VoiceFrame> = {}): VoiceFrame => ({
  ...emptyVoiceFrame(), enabled: true, sessions: ["s1"], entries, ...over,
});
// Start from an already-on master so the off->on reset does not interfere.
const on = (since = 0): PlayerState => ({ ...initialPlayer(since), enabled: true });

describe("reconcile", () => {
  it("enqueues only ready entries after since", () => {
    const f = frame([
      entry("old", { createdAt: 49 }),
      entry("edge", { createdAt: 50 }),
      entry("new", { createdAt: 51 }),
      entry("gen", { createdAt: 60, state: "generating" }),
      entry("skip", { createdAt: 61, state: "skipped" }),
    ]);
    expect(reconcile(on(50), f, 0).queue).toEqual(["edge", "new"]);
  });

  it("orders new entries by createdAt, after already-queued ones", () => {
    const s1 = reconcile(on(0), frame([entry("b", { createdAt: 20 })]), 0);
    const s2 = reconcile(s1, frame([entry("b", { createdAt: 20 }), entry("d", { createdAt: 40 }), entry("c", { createdAt: 30 })]), 0);
    expect(s2.queue).toEqual(["b", "c", "d"]);
  });

  it("never enqueues the same id twice", () => {
    const f = frame([entry("a")]);
    const s1 = reconcile(on(0), f, 0);
    expect(reconcile(s1, f, 0).queue).toEqual(["a"]);
    const played = finish(next(s1).state);
    expect(reconcile(played, f, 0).queue).toEqual([]);
  });

  it("does not re-enqueue an entry dropped by a session disable once the session is re-enabled", () => {
    const f = frame([entry("a")]);
    const s1 = reconcile(on(0), f, 0);
    const s2 = reconcile(s1, frame([entry("a")], { sessions: [] }), 0);
    expect(s2.queue).toEqual([]);
    expect(reconcile(s2, f, 0).queue).toEqual([]);
  });

  it("ignores entries of sessions that are not enabled", () => {
    const f = frame([entry("a", { sessionId: "other" })]);
    expect(reconcile(on(0), f, 0).queue).toEqual([]);
  });

  it("disabling a session drops its queued ids and keeps the others", () => {
    const f = frame([entry("a"), entry("b", { sessionId: "s2" })], { sessions: ["s1", "s2"] });
    const s1 = reconcile(on(0), f, 0);
    expect(s1.queue).toEqual(["a", "b"]);
    expect(reconcile(s1, { ...f, sessions: ["s2"] }, 0).queue).toEqual(["b"]);
  });

  it("master off clears the queue and enqueues nothing", () => {
    const f = frame([entry("a")]);
    const s1 = reconcile(on(0), f, 0);
    const off = reconcile(s1, { ...f, enabled: false }, 0);
    expect(off.queue).toEqual([]);
    expect(off.enabled).toBe(false);
    expect(reconcile(on(0), { ...f, enabled: false }, 0).queue).toEqual([]);
  });

  it("master on again ignores entries older than the switch", () => {
    const f = frame([entry("backlog", { createdAt: 100 })]);
    const off = reconcile(on(0), { ...f, enabled: false }, 0);
    const back = reconcile(off, f, 500);
    expect(back.since).toBe(500);
    expect(back.queue).toEqual([]);
    const later = reconcile(back, frame([entry("backlog", { createdAt: 100 }), entry("fresh", { createdAt: 600 })]), 700);
    expect(later.queue).toEqual(["fresh"]);
  });

  it("does not move since while the master stays on", () => {
    const f = frame([entry("a", { createdAt: 10 })]);
    expect(reconcile(on(5), f, 9_999).since).toBe(5);
  });

  it("the very first enabled frame counts as off->on", () => {
    const s = reconcile(initialPlayer(0), frame([entry("a", { createdAt: 100 })]), 500);
    expect(s.since).toBe(500);
    expect(s.queue).toEqual([]);
  });

  it("ids no longer ready (unblocked -> skipped) leave the queue", () => {
    const s1 = reconcile(on(0), frame([entry("a", { kind: "blocked" })]), 0);
    expect(s1.queue).toEqual(["a"]);
    const s2 = reconcile(s1, frame([entry("a", { kind: "blocked", state: "skipped" })]), 0);
    expect(s2.queue).toEqual([]);
  });

  it("ids gone from the frame leave the queue", () => {
    const s1 = reconcile(on(0), frame([entry("a"), entry("b")]), 0);
    expect(reconcile(s1, frame([entry("b")]), 0).queue).toEqual(["b"]);
  });

  it("prunes seen to the ids still in the frame", () => {
    const s1 = reconcile(on(0), frame([entry("a"), entry("b")]), 0);
    expect([...reconcile(s1, frame([entry("b")]), 0).seen]).toEqual(["b"]);
  });

  it("leaves the playing id alone", () => {
    const s1 = reconcile(on(0), frame([entry("a")]), 0);
    const p = next(s1).state;
    const s2 = reconcile(p, frame([]), 0);
    expect(s2.playing).toBe("a");
  });
});

describe("next / finish / clearAll / startNow", () => {
  it("next dequeues the head and marks it playing", () => {
    const s = { ...on(0), queue: ["a", "b"] };
    const r = next(s);
    expect(r.play).toBe("a");
    expect(r.state.playing).toBe("a");
    expect(r.state.queue).toEqual(["b"]);
  });

  it("next returns null while playing", () => {
    const s = { ...on(0), queue: ["b"], playing: "a" };
    expect(next(s)).toEqual({ state: s, play: null });
  });

  it("next returns null on an empty queue", () => {
    const s = on(0);
    expect(next(s)).toEqual({ state: s, play: null });
  });

  it("finish clears playing only", () => {
    const s = { ...on(0), queue: ["b"], playing: "a" };
    const r = finish(s);
    expect(r.playing).toBeNull();
    expect(r.queue).toEqual(["b"]);
  });

  it("clearAll empties queue and playing but keeps seen", () => {
    const s = { ...on(0), queue: ["b"], playing: "a", seen: new Set(["a", "b"]) };
    const r = clearAll(s);
    expect(r.playing).toBeNull();
    expect(r.queue).toEqual([]);
    expect([...r.seen]).toEqual(["a", "b"]);
  });

  it("startNow plays the id at once and removes it from the queue", () => {
    const s = { ...on(0), queue: ["b", "c"], playing: "a" };
    const r = startNow(s, "c");
    expect(r.playing).toBe("c");
    expect(r.queue).toEqual(["b"]);
  });
});

describe("mustStop", () => {
  const playing = (): PlayerState => ({ ...on(0), playing: "a" });

  it("is false when nothing plays", () => {
    expect(mustStop(on(0), frame([entry("a")], { enabled: false }))).toBe(false);
  });

  it("when the playing session is disabled", () => {
    expect(mustStop(playing(), frame([entry("a")], { sessions: [] }))).toBe(true);
  });

  it("when the master is off", () => {
    expect(mustStop(playing(), frame([entry("a")], { enabled: false }))).toBe(true);
  });

  it("is false while the playing session stays enabled, even if others are disabled", () => {
    const f = frame([entry("a")], { sessions: ["s1"] });
    expect(mustStop(playing(), f)).toBe(false);
  });

  it("is false when the playing entry is missing from the frame", () => {
    expect(mustStop(playing(), frame([]))).toBe(false);
  });
});
