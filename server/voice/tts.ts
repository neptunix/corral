import type { FetchFn } from "../diagnostics/update/github.ts";

export type TtsProvider = "soniox" | "openrouter";

const SONIOX_URL = "https://tts-rt.soniox.com/tts";
const OPENROUTER_URL = "https://openrouter.ai/api/v1/audio/speech";

export function pickProvider(
  pref: TtsProvider | null,
  keys: { readonly soniox: boolean; readonly openrouter: boolean },
): TtsProvider | null {
  if (pref !== null && keys[pref]) return pref;
  if (keys.soniox) return "soniox";
  if (keys.openrouter) return "openrouter";
  return null;
}

export async function synthesize(opts: {
  readonly provider: TtsProvider;
  readonly fetch: FetchFn;
  readonly text: string;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly cfg: {
    readonly sonioxKey: string;
    readonly sonioxModel: string;
    readonly sonioxVoice: string;
    readonly openrouterKey: string;
    readonly openrouterModel: string;
    readonly openrouterVoice: string;
    readonly language: string;
  };
}): Promise<{ audio: Buffer; mime: "audio/mpeg" }> {
  const { cfg } = opts;
  const request = opts.provider === "soniox"
    ? {
        url: SONIOX_URL,
        key: cfg.sonioxKey,
        body: {
          model: cfg.sonioxModel,
          language: cfg.language,
          voice: cfg.sonioxVoice,
          text: opts.text,
          audio_format: "mp3",
        },
      }
    : {
        url: OPENROUTER_URL,
        key: cfg.openrouterKey,
        body: {
          model: cfg.openrouterModel,
          input: opts.text,
          voice: cfg.openrouterVoice,
          response_format: "mp3",
        },
      };
  const res = await opts.fetch(request.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${request.key}`, "Content-Type": "application/json" },
    body: JSON.stringify(request.body),
    signal: AbortSignal.any([opts.signal, AbortSignal.timeout(opts.timeoutMs)]),
  });
  if (!res.ok) throw new Error(`${opts.provider} TTS request failed: HTTP ${String(res.status)}`);
  return { audio: Buffer.from(await res.arrayBuffer()), mime: "audio/mpeg" };
}
