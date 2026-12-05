import type { FetchFn } from "../diagnostics/update/github.ts";

export type TtsProvider = "soniox" | "openrouter";

/** ~4 min of 192 kbps mp3, above the longest spoken text (VOICE_SPOKEN_MAX_CHARS); stops a runaway body being buffered and retained. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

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
  const audio = await readCapped(res, opts.provider);
  if (audio.length === 0) throw new Error(`${opts.provider} TTS returned no audio`);
  return { audio, mime: "audio/mpeg" };
}

async function readCapped(res: Response, provider: TtsProvider): Promise<Buffer> {
  const tooLarge = (): Error => new Error(`${provider} TTS response exceeds ${String(MAX_AUDIO_BYTES)} bytes`);
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_AUDIO_BYTES) throw tooLarge();
  if (res.body === null) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_AUDIO_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
