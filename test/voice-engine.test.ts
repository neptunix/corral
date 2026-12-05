import { SessionRowSchema, type SessionRow } from "@shared/schema";
import { VoiceFrameSchema, type VoiceMode } from "@shared/voice-schema";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import type { FetchFn } from "../server/diagnostics/update/github.ts";
import type { RegistryRecord } from "../server/session-registry.ts";
import { createVoiceEngine, type VoiceEngine } from "../server/voice/engine.ts";
import { createVoiceSettingsStore, type VoiceSettingsStore } from "../server/voice/store.ts";
import type { TurnRead } from "../server/voice/turn-text.ts";

const ENV: HerdrEnv = { id: "local", label: "Local", kind: "local", claudeConfigDirs: [], spawnCommand: "claude", repos: {} };
const SONIOX_KEY = "sx-secret-key";
const OPENROUTER_KEY = "or-secret-key";
const AUDIO = new Uint8Array([9, 8, 7]);

type Handler = (init: RequestInit) => Promise<Response>;

function rec(sessionId: string, fields: Partial<Omit<RegistryRecord, "sessionId">> = {}): RegistryRecord {
  return { sessionId, status: "idle", updatedAt: 1, ...fields };
}
function row(paneId: string, sessionId: string, tab = "Tab"): SessionRow {
  return SessionRowSchema.parse({ env: "local", paneId, status: "idle", agent: "claude", cwd: "/repo", tab, workspace: "w", sessionId });
}
function reply(messageId: string, response = "All done.", prompt: string | null = null): TurnRead {
  return { kind: "reply", turn: { messageId, response, prompt } };
}
function chatBody(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
}
function hang(init: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => { reject(new DOMException("aborted", "AbortError")); });
  });
}
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise<void>((r) => { setTimeout(r, 0); });
}

interface Harness {
  readonly engine: VoiceEngine;
  readonly store: VoiceSettingsStore;
  readonly readCalls: Map<string, number>;
  readonly chatCalls: RequestInit[];
  readonly ttsCalls: RequestInit[];
  readonly handlers: { chat: Handler; tts: Handler };
  say(sessionId: string, ...reads: (TurnRead | Promise<TurnRead>)[]): void;
  feed(records: RegistryRecord[], rows?: SessionRow[], read?: { status?: "ok" | "read-error"; truncated?: boolean }): void;
}

async function setup(o: {
  master?: boolean; sessions?: string[]; mode?: VoiceMode;
  keys?: { openrouter: string | null; soniox: string | null };
  nextId?: () => string;
} = {}): Promise<Harness> {
  const store = createVoiceSettingsStore({ dataDir: mkdtempSync(path.join(tmpdir(), "voice-engine-")) });
  if (o.master ?? true) await store.setMaster(true);
  await store.setMode(o.mode ?? "summary");
  for (const id of o.sessions ?? ["s1"]) await store.setSession(id, true);

  const scripts = new Map<string, (TurnRead | Promise<TurnRead>)[]>();
  const readCalls = new Map<string, number>();
  const chatCalls: RequestInit[] = [];
  const ttsCalls: RequestInit[] = [];
  const handlers: { chat: Handler; tts: Handler } = {
    chat: () => Promise.resolve(chatBody("Spoken summary.")),
    tts: () => Promise.resolve(new Response(AUDIO, { status: 200 })),
  };
  const fetch: FetchFn = (url, init) => {
    if (url.includes("chat/completions")) { chatCalls.push(init); return handlers.chat(init); }
    ttsCalls.push(init);
    return handlers.tts(init);
  };
  let n = 0;
  const engine = createVoiceEngine({
    settings: store,
    readTurn: (_env, sessionId) => {
      readCalls.set(sessionId, (readCalls.get(sessionId) ?? 0) + 1);
      const queue = scripts.get(sessionId) ?? [];
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return Promise.resolve(next ?? { kind: "unreadable" });
    },
    fetch,
    keys: o.keys ?? { openrouter: OPENROUTER_KEY, soniox: SONIOX_KEY },
    retryDelayMs: 0,
    newId: o.nextId ?? (() => { n += 1; return `e${String(n)}`; }),
  });
  return {
    engine, store, readCalls, chatCalls, ttsCalls, handlers,
    say: (id, ...reads) => { scripts.set(id, reads); },
    feed: (records, rows, read) => {
      engine.onRegistry(
        ENV,
        { records, status: read?.status ?? "ok", truncated: read?.truncated ?? false },
        rows ?? records.map((r) => row(`p-${r.sessionId}`, r.sessionId)),
      );
    },
  };
}

// Session s1 is seeded on reply m0 and a tab is listening.
async function seeded(o: Parameters<typeof setup>[0] = {}): Promise<Harness & { close: () => void }> {
  const h = await setup(o);
  h.say("s1", reply("m0"));
  h.feed([rec("s1")]);
  await settle();
  return { ...h, close: h.engine.listenerOpened() };
}

async function finish(h: Harness, updatedAt: number, ...reads: TurnRead[]): Promise<void> {
  h.say("s1", ...reads);
  h.feed([rec("s1", { updatedAt })]);
  await settle();
}

describe("voice engine", () => {
  it("finished on enabled session with listener produces ready entry with audio", async () => {
    const h = await seeded();
    await finish(h, 2, reply("m1", "All done."));
    const [entry] = h.engine.frame().entries;
    expect(h.engine.frame().entries).toHaveLength(1);
    expect(entry).toMatchObject({ id: "e1", sessionId: "s1", name: "Tab", kind: "finished", state: "ready", hasAudio: true, note: null });
    expect(h.engine.entryText("e1")).toBe("Tab: Spoken summary.");
    expect(h.engine.clip("e1")).toEqual({ audio: Buffer.from(AUDIO), mime: "audio/mpeg" });
    expect([h.chatCalls.length, h.ttsCalls.length]).toEqual([1, 1]);
  });

  it("no listener → no entry, fetch never called; lastSpoken still advances", async () => {
    const h = await setup();
    h.say("s1", reply("m0"));
    h.feed([rec("s1")]);
    await settle();
    await finish(h, 2, reply("m1"));
    expect(h.engine.frame().entries).toEqual([]);
    expect(h.chatCalls.length + h.ttsCalls.length).toBe(0);
    h.engine.listenerOpened();
    await finish(h, 3, reply("m1"));
    expect(h.engine.frame().entries).toEqual([]);
    await finish(h, 4, reply("m2"));
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("a listener that appears while the read is pending does not get a turn that finished with none", async () => {
    const h = await setup();
    h.say("s1", reply("m0"));
    h.feed([rec("s1")]);
    await settle();
    let release: (r: TurnRead) => void = () => undefined;
    h.say("s1", new Promise<TurnRead>((resolve) => { release = resolve; }));
    h.feed([rec("s1", { updatedAt: 2 })]);
    await settle();
    const close = h.engine.listenerOpened();
    release(reply("m1"));
    await settle();
    expect(h.engine.frame().entries).toEqual([]);
    expect(h.chatCalls.length + h.ttsCalls.length).toBe(0);
    expect(close).toBeTypeOf("function");
    await finish(h, 3, reply("m1"));
    expect(h.engine.frame().entries).toEqual([]);
    await finish(h, 4, reply("m2"));
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("disabled session → no entry, fetch never called", async () => {
    const h = await setup({ sessions: [] });
    h.engine.listenerOpened();
    h.say("s1", reply("m1"));
    h.feed([rec("s1")]);
    await settle();
    await finish(h, 2, reply("m1"));
    expect(h.engine.frame().entries).toEqual([]);
    expect(h.chatCalls.length + h.ttsCalls.length).toBe(0);
    expect(h.readCalls.get("s1") ?? 0).toBe(0);
  });

  it("same messageId as seeded → no entry", async () => {
    const h = await seeded();
    await finish(h, 2, reply("m0"));
    expect(h.engine.frame().entries).toEqual([]);
    expect(h.readCalls.get("s1")).toBe(2);
  });

  it("enable seeds lastSpoken: idle rename after enable emits nothing", async () => {
    const h = await setup({ sessions: [] });
    h.engine.listenerOpened();
    h.say("s1", reply("m0"));
    h.feed([rec("s1")]);
    await settle();
    await h.engine.setSession("s1", true);
    await settle();
    expect(h.readCalls.get("s1")).toBe(1);
    await finish(h, 2, reply("m0"));
    expect(h.engine.frame().entries).toEqual([]);
  });

  it("readTurn null then id → retry finds it", async () => {
    const h = await seeded();
    await finish(h, 2, { kind: "unreadable" }, { kind: "unreadable" }, reply("m1"));
    expect(h.engine.frame().entries).toHaveLength(1);
    expect(h.readCalls.get("s1")).toBe(4);
  });

  it("gives up silently after three retries", async () => {
    const h = await seeded();
    await finish(h, 2, { kind: "unreadable" });
    expect(h.engine.frame().entries).toEqual([]);
    expect(h.readCalls.get("s1")).toBe(5);
  });

  it("TTS failure → ready, hasAudio false, note mentions browser speech", async () => {
    const h = await seeded();
    h.handlers.tts = () => Promise.resolve(new Response("nope", { status: 500 }));
    await finish(h, 2, reply("m1"));
    const [entry] = h.engine.frame().entries;
    expect(entry).toMatchObject({ state: "ready", hasAudio: false });
    expect(entry?.note).toMatch(/voice failed: .*browser speech/);
    expect(h.engine.clip("e1")).toBeNull();
    expect(h.engine.entryText("e1")).toBe("Tab: Spoken summary.");
  });

  it("setSession(false) during generation aborts fetch and marks skipped \"voice turned off\"", async () => {
    const h = await seeded();
    h.handlers.chat = hang;
    h.say("s1", reply("m1"));
    h.feed([rec("s1", { updatedAt: 2 })]);
    await vi.waitFor(() => { expect(h.chatCalls).toHaveLength(1); });
    await h.engine.setSession("s1", false);
    await settle();
    expect(h.chatCalls[0]?.signal?.aborted).toBe(true);
    expect(h.engine.frame().entries[0]).toMatchObject({ state: "skipped", note: "voice turned off", hasAudio: false });
    expect(h.ttsCalls).toHaveLength(0);
  });

  it("setMaster(false) during generation aborts and marks skipped", async () => {
    const h = await seeded();
    h.handlers.chat = hang;
    h.say("s1", reply("m1"));
    h.feed([rec("s1", { updatedAt: 2 })]);
    await vi.waitFor(() => { expect(h.chatCalls).toHaveLength(1); });
    await h.engine.setMaster(false);
    await settle();
    expect(h.engine.frame().entries[0]).toMatchObject({ state: "skipped", note: "voice turned off" });
    expect(h.ttsCalls).toHaveLength(0);
  });

  it("blocked entry note carries waitingFor", async () => {
    const h = await seeded();
    h.feed([rec("s1", { status: "waiting", waitingFor: "input needed", updatedAt: 2 })]);
    await settle();
    expect(h.engine.frame().entries[0]).toMatchObject({ kind: "blocked", state: "ready", hasAudio: true, note: "input needed" });
    expect(h.engine.entryText("e1")).toBe("Tab needs you");
    expect(h.chatCalls).toHaveLength(0);
    expect(h.ttsCalls).toHaveLength(1);
  });

  it("paneMove carries the flag", async () => {
    const h = await seeded();
    h.say("s2", reply("n0"));
    h.feed([rec("s2")], [row("p-s1", "s2")]);
    await settle();
    expect(h.store.get().sessions).toEqual({ s2: true });
    expect(h.readCalls.get("s2")).toBe(1);
    h.say("s2", reply("n0"));
    h.feed([rec("s2", { updatedAt: 2 })], [row("p-s1", "s2")]);
    await settle();
    expect(h.engine.frame().entries).toEqual([]);
    h.say("s2", reply("n1"));
    h.feed([rec("s2", { updatedAt: 3 })], [row("p-s1", "s2")]);
    await settle();
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("history capped at 50", async () => {
    const h = await seeded({ mode: "verbatim" });
    for (let i = 1; i <= 55; i += 1) await finish(h, i + 1, reply(`m${String(i)}`));
    const { entries } = h.engine.frame();
    expect(entries).toHaveLength(50);
    expect(entries[0]?.id).toBe("e6");
    expect(entries[49]?.id).toBe("e55");
    expect(h.engine.clip("e1")).toBeNull();
    expect(h.engine.entryText("e1")).toBeNull();
    expect(h.engine.clip("e6")).not.toBeNull();
  });

  it("name comes from the registry record when the row has no claudeName", async () => {
    const h = await seeded({ sessions: ["s1", "s2"], mode: "verbatim" });
    h.say("s2", reply("n0"));
    h.feed(
      [rec("s1", { name: "billing  refactor plan for later" }), rec("s2", { name: null })],
      [row("p1", "s1", "ignored tab"), row("p2", "s2", "alpha beta gamma delta epsilon")],
    );
    await settle();
    h.say("s1", reply("m1"));
    h.say("s2", reply("n1"));
    h.feed(
      [rec("s1", { name: "billing  refactor plan for later", updatedAt: 2 }), rec("s2", { name: null, updatedAt: 2 })],
      [row("p1", "s1", "ignored tab"), row("p2", "s2", "alpha beta gamma delta epsilon")],
    );
    await settle();
    expect(h.engine.frame().entries.map((e) => e.name).sort()).toEqual(["alpha beta gamma delta", "billing refactor plan for"]);
  });

  it("candidate during pending seed waits", async () => {
    const h = await setup({ mode: "verbatim" });
    h.engine.listenerOpened();
    let release: (r: TurnRead) => void = () => undefined;
    h.say("s1", new Promise<TurnRead>((r) => { release = r; }), reply("m1"));
    h.feed([rec("s1")]);
    h.feed([rec("s1", { updatedAt: 2 })]);
    await settle();
    expect(h.readCalls.get("s1")).toBe(1);
    expect(h.engine.frame().entries).toEqual([]);
    release(reply("m0"));
    await settle();
    expect(h.readCalls.get("s1")).toBe(2);
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("failed seed makes the next readTurn the seed (silent)", async () => {
    const h = await setup({ mode: "verbatim" });
    h.engine.listenerOpened();
    h.say("s1", { kind: "unreadable" });
    h.feed([rec("s1")]);
    await settle();
    await finish(h, 2, reply("m1"));
    expect(h.engine.frame().entries).toEqual([]);
    await finish(h, 3, reply("m1"));
    expect(h.engine.frame().entries).toEqual([]);
    await finish(h, 4, reply("m2"));
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("enable while busy (awaiting) → the next busy→idle reply is spoken", async () => {
    const h = await setup({ sessions: [], mode: "verbatim" });
    h.engine.listenerOpened();
    h.say("s1", { kind: "awaiting", lastAssistantId: "m0" });
    h.feed([rec("s1", { status: "busy" })]);
    await settle();
    await h.engine.setSession("s1", true);
    await settle();
    await finish(h, 2, reply("m1"));
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("incomplete then reply on retry → spoken once with the final text", async () => {
    const h = await seeded({ mode: "verbatim" });
    await finish(h, 2, { kind: "incomplete", lastAssistantId: "m1" }, reply("m1", "The final answer."));
    expect(h.engine.frame().entries).toHaveLength(1);
    expect(h.engine.entryText("e1")).toBe("Tab: The final answer.");
  });

  it("master off, turn finishes, master on, rename → no entry", async () => {
    const h = await seeded();
    await h.engine.setMaster(false);
    await finish(h, 2, reply("m1"));
    expect(h.readCalls.get("s1")).toBe(1);
    await h.engine.setMaster(true);
    await settle();
    await finish(h, 3, reply("m1"));
    expect(h.engine.frame().entries).toEqual([]);
  });

  it("truncated read leaves state unchanged", async () => {
    const h = await seeded();
    h.say("s1", reply("m1"));
    h.feed([rec("s1", { updatedAt: 2 })], undefined, { truncated: true });
    h.feed([rec("s1", { updatedAt: 2 })], undefined, { status: "read-error" });
    await settle();
    expect(h.engine.frame().entries).toEqual([]);
    expect(h.readCalls.get("s1")).toBe(1);
    h.feed([rec("s1", { updatedAt: 2 })]);
    await settle();
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("last listener closes between summary and TTS → skipped, TTS never called", async () => {
    const h = await seeded();
    h.handlers.chat = () => { h.close(); return Promise.resolve(chatBody("Spoken summary.")); };
    await finish(h, 2, reply("m1"));
    expect(h.engine.frame().entries[0]).toMatchObject({ state: "skipped", note: "no tab open" });
    expect(h.ttsCalls).toHaveLength(0);
  });

  it("summary timeout → verbatim note, entry ready", async () => {
    const h = await seeded();
    h.handlers.chat = () => Promise.reject(new DOMException("timed out", "TimeoutError"));
    await finish(h, 2, reply("m1", "Plain **answer** here."));
    const [entry] = h.engine.frame().entries;
    expect(entry).toMatchObject({ state: "ready", hasAudio: true });
    expect(entry?.note).toMatch(/^summary failed: .*, spoke verbatim$/);
    expect(h.engine.entryText("e1")).toBe("Tab: Plain answer here.");
  });

  it("listener close twice decrements once", async () => {
    const h = await seeded();
    const second = h.engine.listenerOpened();
    second();
    second();
    await finish(h, 2, reply("m1"));
    expect(h.engine.frame().entries).toHaveLength(1);
    h.close();
    await finish(h, 3, reply("m2"));
    expect(h.engine.frame().entries).toHaveLength(1);
  });

  it("unblocked marks blocked skipped \"no longer waiting\" and keeps it in history", async () => {
    const h = await seeded();
    h.feed([rec("s1", { status: "waiting", waitingFor: "input needed", updatedAt: 2 })]);
    await settle();
    await finish(h, 3, reply("m0"));
    expect(h.engine.frame().entries).toHaveLength(1);
    expect(h.engine.frame().entries[0]).toMatchObject({ kind: "blocked", state: "skipped", note: "no longer waiting", hasAudio: false });
    expect(h.engine.clip("e1")).toBeNull();
  });

  it("unblocked aborts a blocked entry still generating", async () => {
    const h = await seeded();
    h.handlers.tts = hang;
    h.feed([rec("s1", { status: "waiting", waitingFor: "input needed", updatedAt: 2 })]);
    await vi.waitFor(() => { expect(h.ttsCalls).toHaveLength(1); });
    await finish(h, 3, reply("m0"));
    expect(h.ttsCalls[0]?.signal?.aborted).toBe(true);
    expect(h.engine.frame().entries[0]).toMatchObject({ state: "skipped", note: "no longer waiting" });
  });

  it("empty rendered text is replaced by '<name> finished' before TTS", async () => {
    const h = await seeded();
    h.handlers.chat = () => Promise.resolve(chatBody("   "));
    await finish(h, 2, reply("m1", "Something."));
    expect(h.engine.entryText("e1")).toBe("Tab finished");
    expect(typeof h.ttsCalls[0]?.body === "string" ? h.ttsCalls[0].body : "").toContain("Tab finished");

    const v = await seeded({ mode: "verbatim" });
    await finish(v, 2, reply("m1", "```\ncode only\n```"));
    expect(v.engine.entryText("e1")).toBe("Tab finished");
    expect(v.chatCalls).toHaveLength(0);
    expect(v.ttsCalls).toHaveLength(1);

    const s = await seeded();
    await finish(s, 2, reply("m1", "```\ncode only\n```"));
    expect(s.engine.entryText("e1")).toBe("Tab finished");
    expect(s.chatCalls).toHaveLength(0);
  });

  it("frame exposes key booleans only and no error leaks a key", async () => {
    const h = await seeded();
    h.handlers.tts = () => Promise.reject(new Error(`network down for ${SONIOX_KEY}`));
    await finish(h, 2, reply("m1"));
    const frame = h.engine.frame();
    expect(VoiceFrameSchema.parse(frame).keys).toEqual({ openrouter: true, soniox: true });
    expect(frame.provider).toBe("soniox");
    expect(frame.sessions).toEqual(["s1"]);
    const wire = JSON.stringify(frame);
    expect(wire).not.toContain(SONIOX_KEY);
    expect(wire).not.toContain(OPENROUTER_KEY);
    expect(frame.entries[0]?.note).toContain("voice failed");
  });

  it("awaiting is dropped", async () => {
    const h = await seeded();
    await finish(h, 2, { kind: "awaiting", lastAssistantId: "m0" });
    expect(h.engine.frame().entries).toEqual([]);
    expect(h.readCalls.get("s1")).toBe(2);
    expect(h.chatCalls.length + h.ttsCalls.length).toBe(0);
  });

  it("no TTS key → ready without audio, browser speech note, no TTS fetch", async () => {
    const h = await seeded({ mode: "verbatim", keys: { openrouter: null, soniox: null } });
    await finish(h, 2, reply("m1"));
    expect(h.engine.frame().entries[0]).toMatchObject({ state: "ready", hasAudio: false });
    expect(h.engine.frame().entries[0]?.note).toContain("browser speech");
    expect(h.engine.entryText("e1")).toBe("Tab: All done.");
    expect(h.ttsCalls).toHaveLength(0);
  });

  it("a reply equal to the seeded lastAssistantId is not spoken", async () => {
    const h = await setup({ sessions: [], mode: "verbatim" });
    h.engine.listenerOpened();
    h.say("s1", { kind: "awaiting", lastAssistantId: "m0" });
    h.feed([rec("s1", { status: "busy" })]);
    await settle();
    await h.engine.setSession("s1", true);
    await settle();
    await finish(h, 2, reply("m0"));
    expect(h.engine.frame().entries).toEqual([]);
  });

  it("summary failure note never carries a key", async () => {
    const h = await seeded();
    h.handlers.chat = () => Promise.reject(new Error(`network down for ${OPENROUTER_KEY}`));
    await finish(h, 2, reply("m1"));
    const note = h.engine.frame().entries[0]?.note ?? "";
    expect(note).toContain("summary failed");
    expect(note).not.toContain(OPENROUTER_KEY);
  });

  it("master off at first sighting reads nothing; master on seeds the session", async () => {
    const h = await setup({ master: false, mode: "verbatim" });
    h.engine.listenerOpened();
    h.say("s1", reply("m0"));
    h.feed([rec("s1")]);
    await settle();
    expect(h.readCalls.get("s1") ?? 0).toBe(0);
    await h.engine.setMaster(true);
    await settle();
    expect(h.readCalls.get("s1")).toBe(1);
    await finish(h, 2, reply("m0"));
    expect(h.engine.frame().entries).toEqual([]);
  });

  it("subscribers hear every state change and can unsubscribe", async () => {
    const h = await seeded();
    const cb = vi.fn();
    const off = h.engine.subscribe(cb);
    await finish(h, 2, reply("m1"));
    expect(cb.mock.calls.length).toBeGreaterThanOrEqual(2);
    off();
    cb.mockClear();
    await finish(h, 3, reply("m2"));
    expect(cb).not.toHaveBeenCalled();
  });
});
