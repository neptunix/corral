import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createVoiceSettingsStore } from "../server/voice/store.ts";

function tmp(): string { return mkdtempSync(path.join(tmpdir(), "voice-store-")); }

afterEach(() => { vi.restoreAllMocks(); });

describe("voice settings store", () => {
  it("defaults when file missing", () => {
    expect(createVoiceSettingsStore({ dataDir: tmp() }).get()).toEqual({ enabled: false, mode: "summary", sessions: {} });
  });

  it("setSession persists and reloads", async () => {
    const dir = path.join(tmp(), "not-yet-created");
    const store = createVoiceSettingsStore({ dataDir: dir });
    await store.setSession("s1", true);
    expect(createVoiceSettingsStore({ dataDir: dir }).get().sessions.s1).toBe(true);
    await store.setSession("s1", false);
    expect(store.get().sessions).toEqual({});
    expect(createVoiceSettingsStore({ dataDir: dir }).get().sessions).toEqual({});
  });

  it("persists master and mode", async () => {
    const dir = tmp();
    const store = createVoiceSettingsStore({ dataDir: dir });
    await store.setMaster(true);
    await store.setMode("verbatim");
    expect(createVoiceSettingsStore({ dataDir: dir }).get()).toMatchObject({ enabled: true, mode: "verbatim" });
  });

  it("carry moves only an enabled flag", async () => {
    const store = createVoiceSettingsStore({ dataDir: tmp() });
    await store.setSession("s1", true);
    await store.carry("s1", "s2");
    expect(store.get().sessions).toEqual({ s2: true });
    await store.carry("s1", "s3");
    expect(store.get().sessions).toEqual({ s2: true });
  });

  it("concurrent mutations all land in memory and on disk", async () => {
    const dir = tmp();
    const store = createVoiceSettingsStore({ dataDir: dir });
    await Promise.all([store.setSession("a", true), store.setSession("b", true)]);
    expect(store.get().sessions).toEqual({ a: true, b: true });
    expect(createVoiceSettingsStore({ dataDir: dir }).get().sessions).toEqual({ a: true, b: true });
  });

  it("a failed write leaves get() unchanged", async () => {
    const dir = tmp();
    mkdirSync(path.join(dir, "voice.json.tmp"));
    const store = createVoiceSettingsStore({ dataDir: dir });
    await expect(store.setMaster(true)).rejects.toThrow();
    expect(store.get().enabled).toBe(false);
  });

  it("invalid file falls back to defaults with one warning", () => {
    const dir = tmp();
    writeFileSync(path.join(dir, "voice.json"), JSON.stringify({ mode: "nope" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => { /* silence */ });
    expect(createVoiceSettingsStore({ dataDir: dir }).get()).toEqual({ enabled: false, mode: "summary", sessions: {} });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
