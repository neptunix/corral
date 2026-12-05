// @vitest-environment jsdom
import type { VoiceEntryMeta, VoiceFrame } from "@shared/voice-schema";
import { emptyVoiceFrame } from "@shared/voice-schema";
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, ApiError } from "../web/src/lib/api";
import { usePlayer } from "../web/src/voice/usePlayer";

class FakeAudio {
  static all: FakeAudio[] = [];
  static playResult: () => Promise<void> = () => Promise.resolve();
  readonly listeners = new Map<string, (() => void)[]>();
  readonly pause = vi.fn();
  readonly play = vi.fn(() => FakeAudio.playResult());
  constructor(readonly src: string) { FakeAudio.all.push(this); }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  fire(type: string): void { for (const fn of this.listeners.get(type) ?? []) fn(); }
}

class FakeUtterance {
  static all: FakeUtterance[] = [];
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  voice: unknown = undefined;
  constructor(readonly text: string) { FakeUtterance.all.push(this); }
}

const synth = { speak: vi.fn(), cancel: vi.fn(), getVoices: vi.fn((): unknown[] => []) };

const entry = (id: string, over: Partial<VoiceEntryMeta> = {}): VoiceEntryMeta => ({
  id, sessionId: "s1", name: "n", kind: "finished", state: "ready", hasAudio: true, note: null, createdAt: Date.now() + 60_000, ...over,
});
const frame = (entries: VoiceEntryMeta[], over: Partial<VoiceFrame> = {}): VoiceFrame => ({
  ...emptyVoiceFrame(), enabled: true, sessions: ["s1"], entries, ...over,
});
const off = (): VoiceFrame => frame([], { enabled: false });

beforeEach(() => {
  FakeAudio.all = [];
  FakeAudio.playResult = () => Promise.resolve();
  FakeUtterance.all = [];
  synth.speak.mockReset();
  synth.cancel.mockReset();
  synth.getVoices.mockReset();
  synth.getVoices.mockReturnValue([]);
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  vi.stubGlobal("speechSynthesis", synth);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// Off, then an empty enabled frame as the off->on edge; entries arrive on later frames.
function mount(initial: VoiceFrame | null = off()) {
  const h = renderHook(({ f }: { f: VoiceFrame | null }) => usePlayer(f), { initialProps: { f: initial } });
  const push = (f: VoiceFrame | null): void => { h.rerender({ f }); };
  if (initial !== null) push(frame([]));
  return { ...h, push };
}
const unlockIt = (): void => { act(() => { fireEvent.pointerDown(window); }); };

describe("usePlayer unlock", () => {
  it("plays nothing before the first gesture, then plays what accumulated", () => {
    const { push, result } = mount();
    push(frame([entry("a")]));
    expect(FakeAudio.all).toHaveLength(0);
    expect(result.current.queue).toEqual(["a"]);
    expect(result.current.unlocked).toBe(false);
    unlockIt();
    expect(result.current.unlocked).toBe(true);
    expect(FakeAudio.all).toHaveLength(1);
    expect(result.current.playing).toBe("a");
  });

  it("unlocks on keydown too", () => {
    const { result } = mount();
    act(() => { fireEvent.keyDown(window, { key: "x" }); });
    expect(result.current.unlocked).toBe(true);
  });

  it("unlocks on a gesture whose target stops propagation", () => {
    const { result } = mount();
    const el = document.createElement("button");
    el.addEventListener("pointerdown", (e) => { e.stopPropagation(); });
    document.body.append(el);
    act(() => { fireEvent.pointerDown(el); });
    el.remove();
    expect(result.current.unlocked).toBe(true);
  });

  it("registers and removes its gesture listeners in the capture phase", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = mount();
    unmount();
    for (const type of ["pointerdown", "keydown"]) {
      const added = add.mock.calls.find((c) => c[0] === type);
      const removed = remove.mock.calls.find((c) => c[0] === type);
      expect(added?.[2], type).toMatchObject({ capture: true });
      expect(removed?.[2], type).toMatchObject({ capture: true });
    }
  });

  it("unlock() unlocks without an event", () => {
    const { result } = mount();
    act(() => { result.current.unlock(); });
    expect(result.current.unlocked).toBe(true);
  });
});

describe("usePlayer sequencing", () => {
  it("starts the second entry only after the first ends", () => {
    const { push } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b", { createdAt: Date.now() + 60_001 })]));
    expect(FakeAudio.all.map((a) => a.src)).toEqual([api.voice.clipUrl("a")]);
    act(() => { FakeAudio.all[0]?.fire("ended"); });
    expect(FakeAudio.all.map((a) => a.src)).toEqual([api.voice.clipUrl("a"), api.voice.clipUrl("b")]);
  });

  it("plays one at a time even when frames keep arriving", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    push(frame([entry("a"), entry("b")]));
    expect(FakeAudio.all).toHaveLength(1);
    expect(result.current.queue).toEqual(["b"]);
  });

  it("an audio error advances the queue", () => {
    const { push } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    act(() => { FakeAudio.all[0]?.fire("error"); });
    expect(FakeAudio.all).toHaveLength(2);
  });

  it("a rejected play() advances the queue", async () => {
    FakeAudio.playResult = () => Promise.reject(new Error("NotAllowedError"));
    const { push } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    await waitFor(() => { expect(FakeAudio.all).toHaveLength(2); });
  });

  it("a failed item is skipped, never retried", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    act(() => { FakeAudio.all[0]?.fire("error"); });
    push(frame([entry("a")]));
    expect(FakeAudio.all).toHaveLength(1);
    expect(result.current.playing).toBeNull();
  });

  it("a late ended from a finished item does not skip the next one", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    act(() => { FakeAudio.all[0]?.fire("ended"); });
    act(() => { FakeAudio.all[0]?.fire("error"); });
    expect(result.current.playing).toBe("b");
  });
});

describe("usePlayer speech path", () => {
  it("speaks the text of an entry without audio", async () => {
    vi.spyOn(api.voice, "text").mockResolvedValue("hello there");
    const { push } = mount();
    unlockIt();
    push(frame([entry("a", { hasAudio: false })]));
    await waitFor(() => { expect(synth.speak).toHaveBeenCalledTimes(1); });
    expect(FakeAudio.all).toHaveLength(0);
    expect(FakeUtterance.all.map((u) => u.text)).toEqual(["hello there"]);
    expect(api.voice.text).toHaveBeenCalledWith("a");
  });

  const speakWith = async (voices: unknown[]): Promise<FakeUtterance | undefined> => {
    synth.getVoices.mockReturnValue(voices);
    vi.spyOn(api.voice, "text").mockResolvedValue("hi");
    const { push } = mount();
    unlockIt();
    push(frame([entry("a", { hasAudio: false })]));
    await waitFor(() => { expect(synth.speak).toHaveBeenCalledTimes(1); });
    return FakeUtterance.all[0];
  };

  it("prefers a local voice over a remote one", async () => {
    const remote = { name: "remote", localService: false };
    const local = { name: "local", localService: true };
    const u = await speakWith([remote, local]);
    expect(u?.voice).toBe(local);
  });

  it("speaks with the default voice when every voice is remote", async () => {
    const u = await speakWith([{ name: "remote", localService: false }]);
    expect(u?.voice).toBeUndefined();
  });

  it("speaks with the default voice when the voice list is empty", async () => {
    const u = await speakWith([]);
    expect(u?.voice).toBeUndefined();
  });

  it("speaks when the browser has no getVoices", async () => {
    vi.stubGlobal("speechSynthesis", { speak: synth.speak, cancel: synth.cancel });
    vi.spyOn(api.voice, "text").mockResolvedValue("hi");
    const { push } = mount();
    unlockIt();
    push(frame([entry("a", { hasAudio: false })]));
    await waitFor(() => { expect(synth.speak).toHaveBeenCalledTimes(1); });
  });

  it("an utterance end advances the queue", async () => {
    vi.spyOn(api.voice, "text").mockResolvedValue("one");
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a", { hasAudio: false }), entry("b")]));
    await waitFor(() => { expect(synth.speak).toHaveBeenCalled(); });
    act(() => { FakeUtterance.all[0]?.onend?.(); });
    expect(result.current.playing).toBe("b");
    expect(FakeAudio.all).toHaveLength(1);
  });

  it("an utterance error advances the queue", async () => {
    vi.spyOn(api.voice, "text").mockResolvedValue("one");
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a", { hasAudio: false }), entry("b")]));
    await waitFor(() => { expect(synth.speak).toHaveBeenCalled(); });
    act(() => { FakeUtterance.all[0]?.onerror?.(); });
    expect(result.current.playing).toBe("b");
  });

  it("a failed text fetch skips the item", async () => {
    vi.spyOn(api.voice, "text").mockRejectedValue(new ApiError("gone", "not_found"));
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a", { hasAudio: false }), entry("b")]));
    await waitFor(() => { expect(result.current.playing).toBe("b"); });
    expect(synth.speak).not.toHaveBeenCalled();
  });

  it("does not speak when the item was stopped while its text was loading", async () => {
    let resolve: (t: string) => void = () => undefined;
    vi.spyOn(api.voice, "text").mockReturnValue(new Promise<string>((r) => { resolve = r; }));
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a", { hasAudio: false })]));
    act(() => { result.current.stopAll(); });
    await act(async () => { resolve("late"); await Promise.resolve(); });
    expect(synth.speak).not.toHaveBeenCalled();
  });
});

describe("usePlayer stopping", () => {
  it("stopAll pauses audio, cancels speech and empties the queue", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    act(() => { result.current.stopAll(); });
    expect(FakeAudio.all[0]?.pause).toHaveBeenCalled();
    expect(synth.cancel).toHaveBeenCalled();
    expect(result.current.playing).toBeNull();
    expect(result.current.queue).toEqual([]);
    expect(FakeAudio.all).toHaveLength(1);
  });

  it("stopAll cancels speech even when nothing is playing", () => {
    const { result } = mount();
    act(() => { result.current.stopAll(); });
    expect(synth.cancel).toHaveBeenCalled();
  });

  it("an ended event after stopAll changes nothing", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    act(() => { result.current.stopAll(); });
    push(frame([entry("a"), entry("b")]));
    act(() => { FakeAudio.all[0]?.fire("ended"); });
    expect(result.current.playing).toBe("b");
  });

  it("skip stops the current item and starts the next", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    act(() => { result.current.skip(); });
    expect(FakeAudio.all[0]?.pause).toHaveBeenCalled();
    expect(synth.cancel).toHaveBeenCalled();
    expect(result.current.playing).toBe("b");
  });

  it("disabling the playing session pauses and cancels", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    push(frame([entry("a")], { sessions: [] }));
    expect(FakeAudio.all[0]?.pause).toHaveBeenCalled();
    expect(synth.cancel).toHaveBeenCalled();
    expect(result.current.playing).toBeNull();
  });

  it("master off pauses, cancels and empties the queue", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    push(off());
    expect(FakeAudio.all[0]?.pause).toHaveBeenCalled();
    expect(result.current.playing).toBeNull();
    expect(result.current.queue).toEqual([]);
  });

  it("a frame that leaves the playing session enabled does not interrupt it", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    push(frame([entry("a"), entry("b", { sessionId: "s2" })]));
    expect(FakeAudio.all[0]?.pause).not.toHaveBeenCalled();
    expect(result.current.playing).toBe("a");
  });
});

describe("usePlayer frames and replay", () => {
  it("keeps the same handle when a new frame changes nothing observable", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    const before = result.current;
    push(frame([entry("a")]));
    expect(result.current).toBe(before);
  });

  it("a null frame is a no-op", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    push(null);
    expect(result.current.playing).toBe("a");
    expect(FakeAudio.all[0]?.pause).not.toHaveBeenCalled();
  });

  it("does not play entries that were ready when the master was switched on", () => {
    const { push, result } = mount();
    unlockIt();
    push(off());
    push(frame([entry("old")]));
    expect(result.current.playing).toBeNull();
    expect(FakeAudio.all).toHaveLength(0);
  });

  it("plays a blocked entry that was generating at the edge once it is ready", () => {
    const gen = entry("blk", { kind: "blocked", state: "generating", createdAt: Date.now() - 60_000 });
    const { push, result } = mount(off());
    unlockIt();
    push(frame([gen]));
    expect(result.current.playing).toBeNull();
    push(frame([{ ...gen, state: "ready" }]));
    expect(result.current.playing).toBe("blk");
    expect(FakeAudio.all).toHaveLength(1);
  });

  it("mounts and unmounts without speechSynthesis", () => {
    vi.stubGlobal("speechSynthesis", undefined);
    const { unmount } = mount();
    expect(() => { unmount(); }).not.toThrow();
  });

  it("replay interrupts the current item and plays the requested one", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    act(() => { result.current.replay("c"); });
    expect(FakeAudio.all[0]?.pause).toHaveBeenCalled();
    expect(result.current.playing).toBe("c");
    expect(result.current.queue).toEqual(["b"]);
  });

  it("replay of a queued id takes it out of the queue so it plays once", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a"), entry("b")]));
    act(() => { result.current.replay("b"); });
    expect(result.current.queue).toEqual([]);
    act(() => { FakeAudio.all[1]?.fire("ended"); });
    expect(FakeAudio.all).toHaveLength(2);
    expect(result.current.playing).toBeNull();
  });

  it("replay of the id that is playing starts it over", () => {
    const { push, result } = mount();
    unlockIt();
    push(frame([entry("a")]));
    act(() => { result.current.replay("a"); });
    expect(FakeAudio.all).toHaveLength(2);
    expect(FakeAudio.all[1]?.src).toBe(api.voice.clipUrl("a"));
    expect(result.current.playing).toBe("a");
  });
});

describe("api.voice", () => {
  it("clipUrl is a plain encoded path", () => {
    expect(api.voice.clipUrl("a b")).toBe("/api/voice/clip/a%20b");
  });

  it("text GETs the encoded entry path and returns the string", async () => {
    const f = vi.fn(() => Promise.resolve(Response.json({ text: "hi" })));
    vi.stubGlobal("fetch", f);
    await expect(api.voice.text("a b")).resolves.toBe("hi");
    const calls = f.mock.calls as unknown as [string, RequestInit | undefined][];
    expect(calls.map(([u, i]) => [u, i?.method])).toEqual([["/api/voice/entries/a%20b", undefined]]);
  });

  it("text rejects a body of the wrong shape", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(Response.json({ nope: 1 }))));
    await expect(api.voice.text("x")).rejects.toThrow();
  });

  it("posts master, mode and session as JSON", async () => {
    const f = vi.fn(() => Promise.resolve(Response.json({ ok: true })));
    vi.stubGlobal("fetch", f);
    await api.voice.master(true);
    await api.voice.mode("verbatim");
    await api.voice.session("s1", false);
    const calls = f.mock.calls as unknown as [string, RequestInit][];
    expect(calls.map(([u, i]) => [u, i.method, i.body])).toEqual([
      ["/api/voice/master", "POST", JSON.stringify({ enabled: true })],
      ["/api/voice/mode", "POST", JSON.stringify({ mode: "verbatim" })],
      ["/api/voice/session", "POST", JSON.stringify({ sessionId: "s1", enabled: false })],
    ]);
  });
});
