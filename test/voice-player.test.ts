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
// Start from an already-on master so the off->on edge does not interfere.
const on = (): PlayerState => ({ ...initialPlayer(), enabled: true });

describe("reconcile", () => {
  it("enqueues only ready entries of enabled sessions", () => {
    const f = frame([
      entry("a"),
      entry("gen", { state: "generating" }),
      entry("skip", { state: "skipped" }),
    ]);
    expect(reconcile(on(), f).queue).toEqual(["a"]);
  });

  it("orders new entries by createdAt, after already-queued ones", () => {
    const s1 = reconcile(on(), frame([entry("b", { createdAt: 20 })]));
    const s2 = reconcile(s1, frame([entry("b", { createdAt: 20 }), entry("d", { createdAt: 40 }), entry("c", { createdAt: 30 })]));
    expect(s2.queue).toEqual(["b", "c", "d"]);
  });

  it("never enqueues the same id twice", () => {
    const f = frame([entry("a")]);
    const s1 = reconcile(on(), f);
    expect(reconcile(s1, f).queue).toEqual(["a"]);
    const played = finish(next(s1).state);
    expect(reconcile(played, f).queue).toEqual([]);
  });

  it("does not re-enqueue an entry dropped by a session disable once the session is re-enabled", () => {
    const f = frame([entry("a")]);
    const s1 = reconcile(on(), f);
    const s2 = reconcile(s1, frame([entry("a")], { sessions: [] }));
    expect(s2.queue).toEqual([]);
    expect(reconcile(s2, f).queue).toEqual([]);
  });

  it("does not enqueue an entry that turned ready while its session was off, nor when the session is enabled later", () => {
    const s1 = reconcile(on(), frame([entry("a")], { sessions: [] }));
    expect(s1.queue).toEqual([]);
    expect(reconcile(s1, frame([entry("a")])).queue).toEqual([]);
  });

  it("still enqueues an entry that turned ready while its session is on", () => {
    const s1 = reconcile(on(), frame([]));
    expect(reconcile(s1, frame([entry("a")])).queue).toEqual(["a"]);
  });

  it("returns the same state object when a frame changes nothing", () => {
    const s1 = reconcile(on(), frame([entry("a")]));
    expect(reconcile(s1, frame([entry("a")]))).toBe(s1);
  });

  it("ignores entries of sessions that are not enabled", () => {
    const f = frame([entry("a", { sessionId: "other" })]);
    expect(reconcile(on(), f).queue).toEqual([]);
  });

  it("disabling a session drops its queued ids and keeps the others", () => {
    const f = frame([entry("a"), entry("b", { sessionId: "s2" })], { sessions: ["s1", "s2"] });
    const s1 = reconcile(on(), f);
    expect(s1.queue).toEqual(["a", "b"]);
    expect(reconcile(s1, { ...f, sessions: ["s2"] }).queue).toEqual(["b"]);
  });

  it("master off clears the queue and enqueues nothing", () => {
    const f = frame([entry("a")]);
    const s1 = reconcile(on(), f);
    const off = reconcile(s1, { ...f, enabled: false });
    expect(off.queue).toEqual([]);
    expect(off.enabled).toBe(false);
    expect(reconcile(on(), { ...f, enabled: false }).queue).toEqual([]);
  });

  it("entries ready in the frame that switches the master on are never enqueued", () => {
    const f = frame([entry("backlog", { createdAt: 100 })]);
    const off = reconcile(on(), { ...f, enabled: false });
    const back = reconcile(off, f);
    expect(back.queue).toEqual([]);
    expect(back.seen.has("backlog")).toBe(true);
    expect(reconcile(back, f).queue).toEqual([]);
  });

  it("the first frame after mount counts as the edge when it is already enabled", () => {
    const s = reconcile(initialPlayer(), frame([entry("a"), entry("b", { sessionId: "other" })]));
    expect(s.queue).toEqual([]);
    expect(s.enabled).toBe(true);
    expect(reconcile(s, frame([entry("a"), entry("b", { sessionId: "other" })], { sessions: ["s1", "other"] })).queue).toEqual([]);
  });

  it("a blocked entry generating at the edge is spoken once ready, whatever its createdAt", () => {
    const gen = entry("blk", { kind: "blocked", state: "generating", hasAudio: false, createdAt: 1 });
    const edge = reconcile(initialPlayer(), frame([entry("old"), gen]));
    expect(edge.queue).toEqual([]);
    const ready = reconcile(edge, frame([entry("old"), { ...gen, state: "ready" }]));
    expect(ready.queue).toEqual(["blk"]);
  });

  it("an entry created after the edge still plays", () => {
    const edge = reconcile(initialPlayer(), frame([entry("old")]));
    const s = reconcile(edge, frame([entry("old"), entry("new", { createdAt: 900 })]));
    expect(s.queue).toEqual(["new"]);
  });

  it("master off then on suppresses what became ready while it was off", () => {
    const off = reconcile(on(), frame([], { enabled: false }));
    const back = reconcile(off, frame([entry("while-off")]));
    expect(back.queue).toEqual([]);
  });

  it("ids no longer ready (unblocked -> skipped) leave the queue", () => {
    const s1 = reconcile(on(), frame([entry("a", { kind: "blocked" })]));
    expect(s1.queue).toEqual(["a"]);
    const s2 = reconcile(s1, frame([entry("a", { kind: "blocked", state: "skipped" })]));
    expect(s2.queue).toEqual([]);
  });

  it("ids gone from the frame leave the queue", () => {
    const s1 = reconcile(on(), frame([entry("a"), entry("b")]));
    expect(reconcile(s1, frame([entry("b")])).queue).toEqual(["b"]);
  });

  it("prunes seen to the ids still in the frame", () => {
    const s1 = reconcile(on(), frame([entry("a"), entry("b")]));
    expect([...reconcile(s1, frame([entry("b")])).seen]).toEqual(["b"]);
  });

  it("leaves the playing id alone", () => {
    const s1 = reconcile(on(), frame([entry("a")]));
    const p = next(s1).state;
    const s2 = reconcile(p, frame([]));
    expect(s2.playing).toBe("a");
  });
});

describe("next / finish / clearAll / startNow", () => {
  it("next dequeues the head and marks it playing", () => {
    const s = { ...on(), queue: ["a", "b"] };
    const r = next(s);
    expect(r.play).toBe("a");
    expect(r.state.playing).toBe("a");
    expect(r.state.queue).toEqual(["b"]);
  });

  it("next returns null while playing", () => {
    const s = { ...on(), queue: ["b"], playing: "a" };
    expect(next(s)).toEqual({ state: s, play: null });
  });

  it("next returns null on an empty queue", () => {
    const s = on();
    expect(next(s)).toEqual({ state: s, play: null });
  });

  it("finish clears playing only", () => {
    const s = { ...on(), queue: ["b"], playing: "a" };
    const r = finish(s);
    expect(r.playing).toBeNull();
    expect(r.queue).toEqual(["b"]);
  });

  it("clearAll empties queue and playing but keeps seen", () => {
    const s = { ...on(), queue: ["b"], playing: "a", seen: new Set(["a", "b"]) };
    const r = clearAll(s);
    expect(r.playing).toBeNull();
    expect(r.queue).toEqual([]);
    expect([...r.seen]).toEqual(["a", "b"]);
  });

  it("startNow plays the id at once and removes it from the queue", () => {
    const s = { ...on(), queue: ["b", "c"], playing: "a" };
    const r = startNow(s, "c");
    expect(r.playing).toBe("c");
    expect(r.queue).toEqual(["b"]);
  });
});

describe("mustStop", () => {
  const playing = (): PlayerState => ({ ...on(), playing: "a" });

  it("is false when nothing plays", () => {
    expect(mustStop(on(), frame([entry("a")], { enabled: false }))).toBe(false);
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
