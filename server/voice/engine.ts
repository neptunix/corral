import type { SessionRow } from "@shared/schema";
import type { VoiceFrame, VoiceMode } from "@shared/voice-schema";

import {
  VOICE_HISTORY_MAX, VOICE_LANGUAGE, VOICE_OPENROUTER_MODEL, VOICE_OPENROUTER_TTS_MODEL, VOICE_OPENROUTER_VOICE,
  VOICE_SONIOX_MODEL, VOICE_SONIOX_VOICE, VOICE_SPOKEN_MAX_CHARS, VOICE_TTS_PROVIDER,
} from "../../config.ts";
import type { HerdrEnv } from "../../environments.ts";
import type { FetchFn } from "../diagnostics/update/github.ts";
import { claudeNameOf, type RegistryRead, type RegistryRecord } from "../session-registry.ts";
import { createVoiceHistory, type VoiceClip, type VoiceEntry } from "./history.ts";
import { renderSpoken, stripMarkdown, summarize } from "./render.ts";
import type { VoiceSettingsStore } from "./store.ts";
import { pickProvider, synthesize } from "./tts.ts";
import type { TurnText, TurnRead } from "./turn-text.ts";
import { detectTurns, type TurnCandidate, type TurnResult, type TurnState } from "./turns.ts";

const SUMMARY_TIMEOUT_MS = 20_000;
const TTS_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 3;
const NAME_WORDS = 4;

type SeedState = "pending" | "done" | "failed";

export interface VoiceEngine {
  onRegistry(env: HerdrEnv, read: RegistryRead, rows: readonly SessionRow[]): void;
  frame(): VoiceFrame;
  entryText(id: string): string | null;
  clip(id: string): VoiceClip | null;
  setMaster(on: boolean): Promise<void>;
  setMode(m: VoiceMode): Promise<void>;
  setSession(sessionId: string, on: boolean): Promise<void>;
  listenerOpened(): () => void;
  subscribe(cb: () => void): () => void;
}

export function createVoiceEngine(opts: {
  settings: VoiceSettingsStore;
  readTurn: (env: HerdrEnv, sessionId: string) => Promise<TurnRead>;
  fetch: FetchFn;
  keys: { openrouter: string | null; soniox: string | null };
  now?: () => number;
  retryDelayMs?: number;
  newId?: () => string;
}): VoiceEngine {
  const now = opts.now ?? Date.now;
  const retryDelayMs = opts.retryDelayMs ?? 1500;
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const hasKey = { openrouter: (opts.keys.openrouter ?? "") !== "", soniox: (opts.keys.soniox ?? "") !== "" };

  const subscribers = new Set<() => void>();
  const notify = (): void => {
    for (const cb of subscribers) {
      try { cb(); } catch (err) { warn("subscriber failed", err); }
    }
  };
  const history = createVoiceHistory(VOICE_HISTORY_MAX, notify, redact);

  const envState = new Map<string, { state: TurnState; panes: ReadonlyMap<string, string> }>();
  const sessionEnv = new Map<string, HerdrEnv>();
  const lastSpoken = new Map<string, string | null>();
  const seedState = new Map<string, SeedState>();
  const seedRun = new Map<string, { token: symbol; done: Promise<void> }>();
  let listeners = 0;
  let chain: Promise<void> = Promise.resolve();

  function warn(what: string, err: unknown): void {
    console.warn(`[voice] ${what}: ${redact(err instanceof Error ? err.message : String(err))}`);
  }
  function redact(msg: string): string {
    return [opts.keys.openrouter, opts.keys.soniox].reduce<string>(
      (acc, key) => (key === null || key === "" ? acc : acc.split(key).join("[redacted]")), msg,
    );
  }
  function detach(work: Promise<void>, what: string): void {
    work.catch((err: unknown) => { warn(what, err); });
  }
  function open(sessionId: string): boolean {
    const s = opts.settings.get();
    return s.enabled && s.sessions[sessionId] === true;
  }

  async function readSafe(env: HerdrEnv, sessionId: string): Promise<TurnRead> {
    try {
      return await opts.readTurn(env, sessionId);
    } catch (err) {
      warn("readTurn failed", err);
      return { kind: "unreadable" };
    }
  }

  function applySeed(sessionId: string, read: TurnRead): void {
    if (read.kind === "unreadable") { seedState.set(sessionId, "failed"); return; }
    lastSpoken.set(sessionId, read.kind === "reply" ? read.turn.messageId : read.lastAssistantId);
    seedState.set(sessionId, "done");
  }

  function startSeed(env: HerdrEnv, sessionId: string): void {
    const s = opts.settings.get();
    if (!s.enabled || s.sessions[sessionId] !== true) return;
    const token = Symbol(sessionId);
    seedState.set(sessionId, "pending");
    const done = readSafe(env, sessionId).then((read) => {
      if (seedRun.get(sessionId)?.token === token) applySeed(sessionId, read);
    });
    seedRun.set(sessionId, { token, done });
  }

  async function seedSettled(sessionId: string): Promise<void> {
    while (seedState.get(sessionId) === "pending") {
      const run = seedRun.get(sessionId);
      if (run === undefined) return;
      await run.done;
    }
  }

  function seedEnabledSessions(): void {
    for (const [sessionId, env] of sessionEnv) startSeed(env, sessionId);
  }

  function abortWhere(match: (e: VoiceEntry) => boolean, note: string): void {
    for (const e of history.all()) if (e.state === "generating" && match(e)) history.skip(e, note);
  }

  // Re-checked before every provider call: the operator can turn voice off, or close the last tab, mid-pipeline.
  function proceed(entry: VoiceEntry): boolean {
    if (entry.state !== "generating") return false;
    if (!open(entry.sessionId)) { history.skip(entry, "voice turned off"); return false; }
    if (listeners === 0) { history.skip(entry, "no tab open"); return false; }
    return true;
  }

  function newEntry(sessionId: string, name: string, kind: VoiceEntry["kind"], note: string | null): VoiceEntry {
    return history.add({ id: newId(), sessionId, name, kind, note, createdAt: now() });
  }

  async function voiceEntry(entry: VoiceEntry, text: string, note: string | null): Promise<void> {
    if (!proceed(entry)) return;
    const provider = pickProvider(VOICE_TTS_PROVIDER, hasKey);
    if (provider === null) {
      history.ready(entry, { text, note: joinNotes(note, "no voice key, browser speech"), clip: null });
      return;
    }
    try {
      const out = await synthesize({
        provider, fetch: opts.fetch, text, signal: entry.controller.signal, timeoutMs: TTS_TIMEOUT_MS,
        cfg: {
          sonioxKey: opts.keys.soniox ?? "", sonioxModel: VOICE_SONIOX_MODEL, sonioxVoice: VOICE_SONIOX_VOICE,
          openrouterKey: opts.keys.openrouter ?? "", openrouterModel: VOICE_OPENROUTER_TTS_MODEL,
          openrouterVoice: VOICE_OPENROUTER_VOICE, language: VOICE_LANGUAGE,
        },
      });
      if (entry.state === "generating") history.ready(entry, { text, note, clip: { audio: out.audio, mime: out.mime } });
    } catch (err) {
      if (entry.state !== "generating") return;
      const msg = err instanceof Error ? err.message : String(err);
      history.ready(entry, { text, note: joinNotes(note, `voice failed: ${msg}, browser speech`), clip: null });
    }
  }

  async function speakReply(sessionId: string, name: string, turn: TurnText): Promise<void> {
    const entry = newEntry(sessionId, name, "finished", null);
    if (!proceed(entry)) return;
    const prefix = `${name}: `;
    const maxChars = VOICE_SPOKEN_MAX_CHARS - prefix.length;
    const apiKey = opts.keys.openrouter;
    const summarizer = apiKey === null || apiKey === "" ? null : (prompt: string | null, response: string, signal: AbortSignal) =>
      summarize({
        fetch: opts.fetch, apiKey, model: VOICE_OPENROUTER_MODEL, language: VOICE_LANGUAGE, maxChars,
        prompt, response, signal, timeoutMs: SUMMARY_TIMEOUT_MS,
      });
    let rendered: { text: string; note: string | null };
    try {
      rendered = stripMarkdown(turn.response) === ""
        ? { text: "", note: null }
        : await renderSpoken({ mode: opts.settings.get().mode, summarizer, turn, maxChars, entrySignal: entry.controller.signal });
    } catch (err) {
      // renderSpoken only rethrows when the entry signal aborted, i.e. the operator turned voice off.
      history.skip(entry, entry.controller.signal.aborted ? "voice turned off" : `voice failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (entry.state !== "generating") return;
    await voiceEntry(entry, rendered.text === "" ? `${name} finished` : `${prefix}${rendered.text}`, rendered.note);
  }

  async function handleFinished(env: HerdrEnv, candidate: TurnCandidate, name: string): Promise<void> {
    const id = candidate.sessionId;
    if (!open(id)) return;
    const hadListener = listeners > 0;
    await seedSettled(id);
    for (let attempt = 0; ; attempt += 1) {
      if (!open(id)) return;
      const read = await readSafe(env, id);
      if (!open(id)) return;
      if (seedState.get(id) !== "done") { applySeed(id, read); return; }
      if (read.kind === "awaiting") return;
      if (read.kind === "reply") {
        if (read.turn.messageId === lastSpoken.get(id)) return;
        // Advances before the listener gate: a turn finished with no tab open must never be spoken later.
        lastSpoken.set(id, read.turn.messageId);
        if (!hadListener || listeners === 0) return;
        await speakReply(id, name, read.turn);
        return;
      }
      if (attempt >= MAX_RETRIES) return;
      await new Promise<void>((resolve) => { setTimeout(resolve, retryDelayMs); });
    }
  }

  async function handleBlocked(candidate: TurnCandidate, name: string): Promise<void> {
    if (!open(candidate.sessionId) || listeners === 0) return;
    const entry = newEntry(candidate.sessionId, name, "blocked", candidate.waitingFor);
    await voiceEntry(entry, `${name} needs you`, candidate.waitingFor);
  }

  function dropBlocked(sessionId: string): void {
    for (const e of history.ofSession(sessionId)) {
      if (e.kind === "blocked" && e.state !== "skipped") history.skip(e, "no longer waiting");
    }
  }

  async function dispatch(env: HerdrEnv, out: TurnResult, names: ReadonlyMap<TurnCandidate, string>): Promise<void> {
    for (const move of out.paneMoves) {
      try { await opts.settings.carry(move.from, move.to); } catch (err) { warn("carry failed", err); }
    }
    for (const sessionId of out.firstSightings) startSeed(env, sessionId);
    for (const c of out.candidates) {
      const name = names.get(c) ?? "session";
      if (c.kind === "unblocked") dropBlocked(c.sessionId);
      else if (c.kind === "blocked") detach(handleBlocked(c, name), "blocked turn failed");
      else detach(handleFinished(env, c, name), "finished turn failed");
    }
  }

  function spokenName(c: TurnCandidate, out: TurnResult, env: HerdrEnv, rows: readonly SessionRow[]): string {
    const record = out.state.get(c.sessionId);
    const tab = rows.find((r) => `${env.id}:${r.paneId}` === c.paneKey)?.tab;
    const raw = (record === undefined ? null : claudeNameOf(record)) ?? tab ?? "";
    const name = raw.split(/\s+/).filter((w) => w !== "").slice(0, NAME_WORDS).join(" ");
    return name === "" ? "session" : name;
  }

  return {
    onRegistry(env, read, rows) {
      if (read.status !== "ok" || read.truncated) return;
      const cur = envState.get(env.id) ?? { state: new Map<string, RegistryRecord>(), panes: new Map<string, string>() };
      const out = detectTurns(cur.state, cur.panes, read.records, rows, env.id);
      envState.set(env.id, { state: out.state, panes: out.panes });
      for (const [sessionId, e] of sessionEnv) if (e.id === env.id) sessionEnv.delete(sessionId);
      for (const sessionId of out.state.keys()) sessionEnv.set(sessionId, env);
      const names = new Map(out.candidates.map((c) => [c, spokenName(c, out, env, rows)] as const));
      chain = chain.then(() => dispatch(env, out, names)).catch((err: unknown) => { warn("registry dispatch failed", err); });
    },
    frame() {
      const s = opts.settings.get();
      return {
        enabled: s.enabled,
        mode: s.mode,
        provider: pickProvider(VOICE_TTS_PROVIDER, hasKey),
        keys: { ...hasKey },
        sessions: Object.keys(s.sessions),
        entries: history.metas(),
      };
    },
    entryText: (id) => history.find(id)?.text ?? null,
    clip: (id) => history.find(id)?.clip ?? null,
    async setMaster(on) {
      await opts.settings.setMaster(on);
      if (on) seedEnabledSessions();
      else abortWhere(() => true, "voice turned off");
      notify();
    },
    async setMode(m) {
      await opts.settings.setMode(m);
      notify();
    },
    async setSession(sessionId, on) {
      await opts.settings.setSession(sessionId, on);
      const env = sessionEnv.get(sessionId);
      if (!on) abortWhere((e) => e.sessionId === sessionId, "voice turned off");
      else if (env !== undefined) startSeed(env, sessionId);
      notify();
    },
    listenerOpened() {
      listeners += 1;
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        listeners -= 1;
      };
    },
    subscribe(cb) {
      subscribers.add(cb);
      return () => { subscribers.delete(cb); };
    },
  };
}

function joinNotes(a: string | null, b: string): string {
  return a === null ? b : `${a}; ${b}`;
}
