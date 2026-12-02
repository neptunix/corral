import { VoiceModeSchema, type VoiceMode } from "@shared/voice-schema";
import { existsSync, readFileSync } from "node:fs";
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

  async function update(next: VoiceSettings): Promise<void> {
    settings = next;
    const data = JSON.stringify(next);
    await withMutex(filePath, () => { writeAtomic(filePath, data); });
  }

  return {
    get: () => settings,
    setMaster: (on) => update({ ...settings, enabled: on }),
    setMode: (m) => update({ ...settings, mode: m }),
    setSession: (id, on) => {
      const { [id]: _removed, ...rest } = settings.sessions;
      return update({ ...settings, sessions: on ? { ...rest, [id]: true } : rest });
    },
    carry: async (fromId, toId) => {
      if (settings.sessions[fromId] !== true) return;
      const { [fromId]: _removed, ...rest } = settings.sessions;
      await update({ ...settings, sessions: { ...rest, [toId]: true } });
    },
  };
}
