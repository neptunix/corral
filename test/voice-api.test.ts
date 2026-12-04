import { StreamFrameSchema } from "@shared/board-schema.ts";
import type { Snapshot } from "@shared/schema";
import { emptyVoiceFrame, type VoiceFrame, type VoiceMode } from "@shared/voice-schema";
import { describe, expect, it, vi } from "vitest";

import { ENVIRONMENTS } from "../environments.ts";
import { createApi } from "../server/api.ts";
import type { Poller } from "../server/poller.ts";
import type { VoiceEngine } from "../server/voice/engine.ts";

const snap: Snapshot = { envs: { "work-local": { reachable: true } }, sessions: [] };
const noop = (): void => undefined;
const poller: Poller = {
  getSnapshot: () => snap,
  getAttention: () => ({}),
  onSnapshot: () => noop,
  pollOnce: () => Promise.resolve(),
  refreshEnv: () => Promise.resolve(),
  runClaudeSweepOnce: () => Promise.resolve(),
  applyRegistry: noop,
  start: noop,
  stop: noop,
};

function fakeEngine(frame: VoiceFrame = emptyVoiceFrame()) {
  const state = { listeners: 0, subs: new Set<() => void>() };
  const calls = { setMaster: vi.fn<(on: boolean) => void>(), setMode: vi.fn<(m: VoiceMode) => void>(), setSession: vi.fn<(id: string, on: boolean) => void>() };
  const engine: VoiceEngine = {
    onRegistry: noop,
    frame: () => frame,
    entryText: (id) => (id === "e1" ? "Tab: hello" : null),
    clip: (id) => (id === "e1" ? { audio: Buffer.from([1, 2, 3]), mime: "audio/mpeg" } : null),
    setMaster: (on) => { calls.setMaster(on); return Promise.resolve(); },
    setMode: (m) => { calls.setMode(m); return Promise.resolve(); },
    setSession: (id, on) => { calls.setSession(id, on); return Promise.resolve(); },
    listenerOpened: () => { state.listeners += 1; return () => { state.listeners -= 1; }; },
    subscribe: (cb) => { state.subs.add(cb); return () => { state.subs.delete(cb); }; },
  };
  return { engine, state, calls };
}

const ORIGIN = "http://localhost:5173";
const post = (app: ReturnType<typeof createApi>, path: string, body: unknown, origin: string | null = ORIGIN) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin === null ? {} : { origin }) },
    body: JSON.stringify(body),
  });

const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !cond(); i += 1) await new Promise<void>((r) => { setTimeout(r, 5); });
  expect(cond()).toBe(true);
};

describe("voice routes", () => {
  it("master, mode and session call the engine", async () => {
    const { engine, calls } = fakeEngine();
    const app = createApi({ poller, envs: ENVIRONMENTS, voice: engine });
    expect((await post(app, "/api/voice/master", { enabled: true })).status).toBe(200);
    expect((await post(app, "/api/voice/mode", { mode: "verbatim" })).status).toBe(200);
    expect((await post(app, "/api/voice/session", { sessionId: "s1", enabled: true })).status).toBe(200);
    expect(calls.setMaster).toHaveBeenCalledWith(true);
    expect(calls.setMode).toHaveBeenCalledWith("verbatim");
    expect(calls.setSession).toHaveBeenCalledWith("s1", true);
  });

  it.each([
    ["/api/voice/master", { enabled: "yes" }],
    ["/api/voice/master", {}],
    ["/api/voice/mode", { mode: "loud" }],
    ["/api/voice/session", { sessionId: "", enabled: true }],
    ["/api/voice/session", { sessionId: "s1" }],
  ])("%s rejects bad body %j with 400 and the validation shape", async (path, body) => {
    const { engine, calls } = fakeEngine();
    const res = await post(createApi({ poller, envs: ENVIRONMENTS, voice: engine }), path, body);
    expect(res.status).toBe(400);
    const json: unknown = await res.json();
    expect(json).toMatchObject({ error: { code: "validation", message: expect.any(String) } });
    expect(calls.setMaster).not.toHaveBeenCalled();
    expect(calls.setMode).not.toHaveBeenCalled();
    expect(calls.setSession).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON body with 400", async () => {
    const { engine } = fakeEngine();
    const res = await createApi({ poller, envs: ENVIRONMENTS, voice: engine })
      .request("/api/voice/master", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: "nope" });
    expect(res.status).toBe(400);
  });

  it("entries/:id returns the text, 404 for an unknown id", async () => {
    const { engine } = fakeEngine();
    const app = createApi({ poller, envs: ENVIRONMENTS, voice: engine });
    const ok = await app.request("/api/voice/entries/e1");
    expect(await ok.json()).toEqual({ text: "Tab: hello" });
    expect((await app.request("/api/voice/entries/zzz")).status).toBe(404);
  });

  it("clip/:id returns raw bytes with the entry mime, 404 for an unknown id", async () => {
    const { engine } = fakeEngine();
    const app = createApi({ poller, envs: ENVIRONMENTS, voice: engine });
    const res = await app.request("/api/voice/clip/e1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([1, 2, 3]);
    expect((await app.request("/api/voice/clip/zzz")).status).toBe(404);
  });

  it("every voice route is 404 when no engine is configured", async () => {
    const app = createApi({ poller, envs: ENVIRONMENTS });
    expect((await post(app, "/api/voice/master", { enabled: true })).status).toBe(404);
    expect((await app.request("/api/voice/entries/e1")).status).toBe(404);
    expect((await app.request("/api/voice/clip/e1")).status).toBe(404);
  });
});

describe("voice POSTs are gated on Origin", () => {
  const cases = [
    ["/api/voice/master", { enabled: true }],
    ["/api/voice/mode", { mode: "verbatim" }],
    ["/api/voice/session", { sessionId: "s1", enabled: true }],
  ] as const;

  it.each(cases)("%s: a foreign or missing Origin gets 403 and never reaches the engine", async (path, body) => {
    for (const origin of ["http://evil.example", null]) {
      const { engine, calls } = fakeEngine();
      const app = createApi({ poller, envs: ENVIRONMENTS, voice: engine, allowedOrigins: [ORIGIN] });
      const res = await app.request(path, {
        method: "POST",
        // JSON, not text/plain: the content-type gate would refuse that first and hide the Origin check.
        headers: { "content-type": "application/json", ...(origin === null ? {} : { origin }) },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: "forbidden" } });
      expect(calls.setMaster).not.toHaveBeenCalled();
      expect(calls.setMode).not.toHaveBeenCalled();
      expect(calls.setSession).not.toHaveBeenCalled();
    }
  });

  it("an allowed Origin still reaches the engine", async () => {
    const { engine, calls } = fakeEngine();
    const app = createApi({ poller, envs: ENVIRONMENTS, voice: engine, allowedOrigins: [ORIGIN] });
    expect((await post(app, "/api/voice/master", { enabled: true })).status).toBe(200);
    expect(calls.setMaster).toHaveBeenCalledWith(true);
  });
});

describe("voice routes sit behind the host guard", () => {
  it("rejects a non-loopback Host on a GET and a POST route", async () => {
    const { engine, calls } = fakeEngine();
    const app = createApi({ poller, envs: ENVIRONMENTS, voice: engine });
    const get = await app.request("/api/voice/entries/e1", { headers: { host: "evil.com" } });
    expect(get.status).toBe(403);
    const postRes = await app.request("/api/voice/master", {
      method: "POST", headers: { host: "evil.com", "content-type": "application/json" }, body: JSON.stringify({ enabled: true }),
    });
    expect(postRes.status).toBe(403);
    expect(calls.setMaster).not.toHaveBeenCalled();
  });
});

describe("voice on the stream", () => {
  async function firstFrame(res: Response): Promise<unknown> {
    const reader = res.body?.getReader();
    if (reader === undefined) throw new Error("no body");
    let text = "";
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse((line ?? "").slice("data:".length).trim());
  }

  it("the stream frame parses and carries the engine's voice frame", async () => {
    const frame: VoiceFrame = { ...emptyVoiceFrame(), enabled: true, sessions: ["s1"] };
    const { engine } = fakeEngine(frame);
    const parsed = StreamFrameSchema.parse(await firstFrame(await createApi({ poller, envs: ENVIRONMENTS, voice: engine }).request("/api/stream")));
    expect(parsed.voice).toEqual(frame);
  });

  it("the frame carries an empty voice frame when no engine is configured", async () => {
    const parsed = StreamFrameSchema.parse(await firstFrame(await createApi({ poller, envs: ENVIRONMENTS }).request("/api/stream")));
    expect(parsed.voice).toEqual(emptyVoiceFrame());
  });

  it("opening a stream counts a listener and aborting releases it and the subscription", async () => {
    const { engine, state } = fakeEngine();
    const res = await createApi({ poller, envs: ENVIRONMENTS, voice: engine }).request("/api/stream");
    const reader = res.body?.getReader();
    await reader?.read();
    await until(() => state.listeners === 1 && state.subs.size === 1);
    await reader?.cancel();
    await until(() => state.listeners === 0 && state.subs.size === 0);
  });

  it("a voice state change pushes a fresh frame", async () => {
    const { engine, state } = fakeEngine();
    const res = await createApi({ poller, envs: ENVIRONMENTS, voice: engine }).request("/api/stream");
    const reader = res.body?.getReader();
    await reader?.read();
    await until(() => state.subs.size === 1);
    for (const cb of state.subs) cb();
    const second = await reader?.read();
    expect(new TextDecoder().decode(second?.value)).toContain("data:");
    await reader?.cancel();
  });
});
