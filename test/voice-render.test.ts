import { describe, expect, it } from "vitest";
import { z } from "zod";

import type { FetchFn } from "../server/diagnostics/update/github.ts";
import { renderSpoken, stripMarkdown, summarize, trimAtSentence } from "../server/voice/render.ts";
import type { TurnText } from "../server/voice/turn-text.ts";

interface Call { readonly url: string; readonly init: RequestInit; readonly body: string }

function recordingFetch(respond: () => Response): { fetch: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchFn = (url, init) => {
    calls.push({ url, init, body: typeof init.body === "string" ? init.body : "" });
    return Promise.resolve(respond());
  };
  return { fetch, calls };
}

const turn: TurnText = { messageId: "m1", response: "Hello **world**. Second sentence.", prompt: "do it" };

describe("stripMarkdown", () => {
  it("removes fences and backticks", () => {
    const out = stripMarkdown("# Title\nUse `foo` and **bold** and [a link](http://x.test).\n```ts\nconst a = 1;\n```\nDone.");
    expect(out).not.toContain("```");
    expect(out).not.toContain("const a");
    expect(out).not.toContain("`");
    expect(out).not.toContain("**");
    expect(out).not.toContain("#");
    expect(out).not.toContain("http://x.test");
    expect(out).toContain("Use foo and bold and a link.");
    expect(out).toContain("Done.");
  });
});

describe("trimAtSentence", () => {
  it("cuts at sentence end", () => {
    expect(trimAtSentence("One. Two! Three? Four", 14)).toBe("One. Two!");
    expect(trimAtSentence("One. Two", 100)).toBe("One. Two");
  });
  it("hard-cuts when no sentence end fits", () => {
    expect(trimAtSentence("abcdefghij", 4)).toBe("abcd");
  });
});

function summarizeOpts(fetch: FetchFn, over: { prompt?: string | null; maxChars?: number } = {}) {
  return {
    fetch, apiKey: "k-secret", model: "m/x", language: "en", maxChars: over.maxChars ?? 1000,
    prompt: over.prompt === undefined ? "the prompt" : over.prompt, response: "the reply",
    signal: new AbortController().signal, timeoutMs: 1000,
  };
}

const BodySchema = z.object({
  model: z.string(),
  temperature: z.number(),
  max_tokens: z.number(),
  messages: z.array(z.object({ role: z.string(), content: z.string() })),
});

function parsedBody(call: Call | undefined) {
  return BodySchema.parse(JSON.parse(call?.body ?? ""));
}

describe("summarize", () => {
  // Request/response shape: https://openrouter.ai/docs/api/api-reference/chat/send-chat-completion-request
  it("sends model and parses content", async () => {
    const { fetch, calls } = recordingFetch(() =>
      new Response(JSON.stringify({ choices: [{ message: { content: "spoken text" } }] }), { status: 200 }));
    const out = await summarize(summarizeOpts(fetch));
    expect(out).toBe("spoken text");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: "Bearer k-secret", "Content-Type": "application/json" });
    const body = parsedBody(calls[0]);
    expect(body.model).toBe("m/x");
    expect(body.temperature).toBe(0.3);
    expect(body.max_tokens).toBe(1000);
    expect(body.messages[0]?.role).toBe("system");
    expect(body.messages[0]?.content).toContain("HARD LIMIT: 1000 characters");
    expect(body.messages[0]?.content).not.toContain("{max_chars}");
    expect(body.messages[1]?.role).toBe("user");
    expect(body.messages[1]?.content).toContain("language code 'en'");
    expect(body.messages[1]?.content).toContain("User said: the prompt");
    expect(body.messages[1]?.content).toContain("You said: the reply");
  });

  it("omits the prompt line when there is no prompt", async () => {
    const { fetch, calls } = recordingFetch(() =>
      new Response(JSON.stringify({ choices: [{ message: { content: "x" } }] }), { status: 200 }));
    await summarize(summarizeOpts(fetch, { prompt: null, maxChars: 100 }));
    const body = parsedBody(calls[0]);
    expect(body.messages[1]?.content).not.toContain("User said");
    expect(body.max_tokens).toBe(550);
  });

  it("throws on non-2xx without echoing the key", async () => {
    const { fetch } = recordingFetch(() => new Response("nope", { status: 401 }));
    const err = await summarize(summarizeOpts(fetch)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).toContain("401");
    expect(String(err)).not.toContain("k-secret");
  });

  it("throws when the body fails validation", async () => {
    const { fetch } = recordingFetch(() => new Response(JSON.stringify({ choices: [] }), { status: 200 }));
    await expect(summarize(summarizeOpts(fetch))).rejects.toThrow();
  });
});

describe("renderSpoken", () => {
  const live = new AbortController().signal;

  it("trims a summary longer than maxChars", async () => {
    const out = await renderSpoken({
      mode: "summary", summarizer: () => Promise.resolve("First. Second sentence is long."),
      turn, maxChars: 10, entrySignal: live,
    });
    expect(out).toEqual({ text: "First.", note: null });
  });

  it("falls back to verbatim with note when summarizer throws", async () => {
    const out = await renderSpoken({
      mode: "summary", summarizer: () => Promise.reject(new Error("boom")),
      turn, maxChars: 100, entrySignal: live,
    });
    expect(out).toEqual({ text: "Hello world. Second sentence.", note: "summary failed: boom, spoke verbatim" });
  });

  it("summary mode without summarizer speaks verbatim and notes it", async () => {
    const out = await renderSpoken({ mode: "summary", summarizer: null, turn, maxChars: 100, entrySignal: live });
    expect(out).toEqual({ text: "Hello world. Second sentence.", note: "summary unavailable, spoke verbatim" });
  });

  it("verbatim mode has no note and never calls the summarizer", async () => {
    let called = false;
    const out = await renderSpoken({
      mode: "verbatim", summarizer: () => { called = true; return Promise.resolve("x"); },
      turn, maxChars: 100, entrySignal: live,
    });
    expect(out).toEqual({ text: "Hello world. Second sentence.", note: null });
    expect(called).toBe(false);
  });

  it("verbatim text is trimmed to maxChars", async () => {
    const out = await renderSpoken({ mode: "verbatim", summarizer: null, turn, maxChars: 14, entrySignal: live });
    expect(out.text).toBe("Hello world.");
  });

  it("rethrows when entrySignal was aborted", async () => {
    const ac = new AbortController();
    const abortErr = new DOMException("aborted", "AbortError");
    await expect(renderSpoken({
      mode: "summary",
      summarizer: () => { ac.abort(); return Promise.reject(abortErr); },
      turn, maxChars: 100, entrySignal: ac.signal,
    })).rejects.toBe(abortErr);
  });

  it("summarizer timeout with a live entry signal degrades to verbatim", async () => {
    const out = await renderSpoken({
      mode: "summary",
      summarizer: () => Promise.reject(new DOMException("timed out", "AbortError")),
      turn, maxChars: 100, entrySignal: live,
    });
    expect(out.text).toBe("Hello world. Second sentence.");
    expect(out.note).toContain("summary failed:");
    expect(out.note).toContain("spoke verbatim");
  });
});
