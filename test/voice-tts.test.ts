import { describe, expect, it } from "vitest";

import type { FetchFn } from "../server/diagnostics/update/github.ts";
import { pickProvider, synthesize } from "../server/voice/tts.ts";

interface Call { readonly url: string; readonly init: RequestInit; readonly body: string }

function recordingFetch(respond: () => Response): { fetch: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchFn = (url, init) => {
    calls.push({ url, init, body: typeof init.body === "string" ? init.body : "" });
    return Promise.resolve(respond());
  };
  return { fetch, calls };
}

const cfg = {
  sonioxKey: "sx-secret", sonioxModel: "tts-rt-v2", sonioxVoice: "Kayla",
  openrouterKey: "or-secret", openrouterModel: "vendor/tts", openrouterVoice: "alloy",
  language: "en",
};
const bytes = new Uint8Array([1, 2, 3, 4]);

describe("synthesize", () => {
  it("soniox posts an mp3 request with bearer auth", async () => {
    const { fetch, calls } = recordingFetch(() => new Response(bytes, { status: 200 }));
    const out = await synthesize({
      provider: "soniox", fetch, text: "hi", signal: new AbortController().signal, timeoutMs: 1000, cfg,
    });
    expect(out.mime).toBe("audio/mpeg");
    expect([...out.audio]).toEqual([1, 2, 3, 4]);
    expect(calls[0]?.url).toBe("https://tts-rt.soniox.com/tts");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: "Bearer sx-secret", "Content-Type": "application/json" });
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({
      model: "tts-rt-v2", language: "en", voice: "Kayla", text: "hi", audio_format: "mp3",
    });
  });

  // Contract (raw bytes back, response_format defaults to pcm): https://openrouter.ai/docs/api/api-reference/tts/create-speech
  it("openrouter posts audio/speech", async () => {
    const { fetch, calls } = recordingFetch(() => new Response(bytes, { status: 200 }));
    const out = await synthesize({
      provider: "openrouter", fetch, text: "hi", signal: new AbortController().signal, timeoutMs: 1000, cfg,
    });
    expect(out.mime).toBe("audio/mpeg");
    expect([...out.audio]).toEqual([1, 2, 3, 4]);
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/audio/speech");
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: "Bearer or-secret", "Content-Type": "application/json" });
    expect(JSON.parse(calls[0]?.body ?? "")).toEqual({
      model: "vendor/tts", input: "hi", voice: "alloy", response_format: "mp3",
    });
  });

  it("throws on 402 with the status and no key", async () => {
    const { fetch } = recordingFetch(() => new Response("{}", { status: 402 }));
    const err = await synthesize({
      provider: "openrouter", fetch, text: "hi", signal: new AbortController().signal, timeoutMs: 1000, cfg,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).toContain("402");
    expect(String(err)).not.toContain("or-secret");
  });

  it("passes a signal that follows the entry signal", async () => {
    let seen: AbortSignal | null | undefined;
    const fetch: FetchFn = (_url, init) => { seen = init.signal; return Promise.resolve(new Response(bytes)); };
    const ac = new AbortController();
    await synthesize({ provider: "soniox", fetch, text: "hi", signal: ac.signal, timeoutMs: 1000, cfg });
    expect(seen?.aborted).toBe(false);
    ac.abort();
    expect(seen?.aborted).toBe(true);
  });
});

describe("pickProvider", () => {
  it.each([
    [null, { soniox: true, openrouter: true }, "soniox"],
    [null, { soniox: false, openrouter: true }, "openrouter"],
    ["openrouter", { soniox: true, openrouter: true }, "openrouter"],
    ["openrouter", { soniox: true, openrouter: false }, "soniox"],
    ["soniox", { soniox: false, openrouter: true }, "openrouter"],
    ["soniox", { soniox: false, openrouter: false }, null],
    [null, { soniox: false, openrouter: false }, null],
  ] as const)("pref %s keys %j -> %s", (pref, keys, want) => {
    expect(pickProvider(pref, keys)).toBe(want);
  });
});
