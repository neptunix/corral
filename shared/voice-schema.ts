import { z } from "zod";

export const VoiceModeSchema = z.enum(["summary", "verbatim"]);
export type VoiceMode = z.infer<typeof VoiceModeSchema>;
