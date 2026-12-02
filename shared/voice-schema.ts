import { z } from "zod";

export const VoiceModeSchema = z.enum(["summary", "verbatim"]);
export type VoiceMode = z.infer<typeof VoiceModeSchema>;

export const VoiceEntryMetaSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  name: z.string(),
  kind: z.enum(["finished", "blocked"]),
  state: z.enum(["generating", "ready", "skipped"]),
  hasAudio: z.boolean(),
  note: z.string().nullable(),
  createdAt: z.number(),
});
export type VoiceEntryMeta = z.infer<typeof VoiceEntryMetaSchema>;

export const VoiceFrameSchema = z.object({
  enabled: z.boolean(),
  mode: VoiceModeSchema,
  provider: z.enum(["soniox", "openrouter"]).nullable(),
  keys: z.object({ openrouter: z.boolean(), soniox: z.boolean() }),
  sessions: z.array(z.string()),
  entries: z.array(VoiceEntryMetaSchema),
});
export type VoiceFrame = z.infer<typeof VoiceFrameSchema>;

export const emptyVoiceFrame = (): VoiceFrame => ({
  enabled: false,
  mode: "summary",
  provider: null,
  keys: { openrouter: false, soniox: false },
  sessions: [],
  entries: [],
});
