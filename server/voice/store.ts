import { VoiceModeSchema, type VoiceMode } from "@shared/voice-schema";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import { withMutex, writeAtomic } from "../atomic-store.ts";

export const VoiceSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  mode: VoiceModeSchema.default("summary"),
  sessions: z.record(z.string(), z.literal(true)).default({}),
});
export type VoiceSettings = z.infer<typeof VoiceSettingsSchema>;

export interface VoiceSettingsStore {
  get(): VoiceSettings;
  setMaster(on: boolean): Promise<void>;
  setMode(m: VoiceMode): Promise<void>;
  setSession(sessionId: string, on: boolean): Promise<void>;
  carry(fromId: string, toId: string): Promise<void>;
}

function load(filePath: string): VoiceSettings {
  if (!existsSync(filePath)) return VoiceSettingsSchema.parse({});
  try {
    return VoiceSettingsSchema.parse(JSON.parse(readFileSync(filePath, "utf8")));
  } catch (err) {
    console.warn(`[voice] ignoring unreadable voice.json: ${err instanceof Error ? err.message : String(err)}`);
    return VoiceSettingsSchema.parse({});
  }
}

export function createVoiceSettingsStore(opts: { dataDir: string }): VoiceSettingsStore {
  const filePath = path.join(opts.dataDir, "voice.json");
  let settings = load(filePath);

  // Reducer runs inside the mutex on the freshest state; returning `cur` skips the write.
  function update(reduce: (cur: VoiceSettings) => VoiceSettings): Promise<void> {
    return withMutex(filePath, () => {
      const next = reduce(settings);
      if (next === settings) return;
      mkdirSync(opts.dataDir, { recursive: true });
      writeAtomic(filePath, JSON.stringify(next));
      settings = next;
    });
  }

  function withoutSession(cur: VoiceSettings, id: string): VoiceSettings["sessions"] {
    return Object.fromEntries(Object.entries(cur.sessions).filter(([k]) => k !== id));
  }

  return {
    get: () => settings,
    setMaster: (on) => update((cur) => ({ ...cur, enabled: on })),
    setMode: (m) => update((cur) => ({ ...cur, mode: m })),
    setSession: (id, on) => update((cur) => ({ ...cur, sessions: on ? { ...cur.sessions, [id]: true } : withoutSession(cur, id) })),
    carry: (fromId, toId) => update((cur) => (
      cur.sessions[fromId] === true ? { ...cur, sessions: { ...withoutSession(cur, fromId), [toId]: true } } : cur
    )),
  };
}
