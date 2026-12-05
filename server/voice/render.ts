import { z } from "zod";

import type { TurnText } from "./turn-text.ts";
import type { VoiceMode } from "../../shared/voice-schema.ts";
import type { FetchFn } from "../diagnostics/update/github.ts";

const CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

const SYSTEM_PROMPT = `You are Claude. You will be given context from your conversation with the user.

Re-render your response for listening. It will be read aloud by TTS.
This is a REFORMAT, not a summary: keep every point, decision, caveat and question. Drop only what cannot be spoken. Compress only if the length limit forces you to.
Respond in the same language the conversation is in. If the conversation mixes languages, mix them naturally.

GUIDELINES:
1. HARD LIMIT: {max_chars} characters. Count them. If the response does not fit, compress the least important passages - never cut the ending, since questions and next steps live there.
2. Turn tables into spoken sentences. Turn lists into flowing speech with ordinals.
3. Drop code blocks, file paths, URLs and identifiers - say what they were about instead.
4. Write symbols, abbreviations and numbers the way they are pronounced.
5. Use natural spoken language - no emojis, markdown, backticks or headings.
6. If Claude asked the user questions or needs a decision, keep those in full - this is important so the user knows they need to respond.
7. Avoid commas after names - TTS friendly.
8. No preamble like 'here is the summary' - start straight with the content.

Generate ONLY the spoken text, nothing else.`;

const ChatResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

export function stripMarkdown(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/(\*\*|__|\*|_)(\S(?:[\s\S]*?\S)?)\1/g, "$2")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function trimAtSentence(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  const cut = Math.max(head.lastIndexOf("."), head.lastIndexOf("!"), head.lastIndexOf("?"));
  return cut >= 0 ? head.slice(0, cut + 1) : head;
}

export async function summarize(opts: {
  readonly fetch: FetchFn;
  readonly apiKey: string;
  readonly model: string;
  readonly language: string;
  readonly maxChars: number;
  readonly prompt: string | null;
  readonly response: string;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}): Promise<string> {
  const context = [
    ...(opts.prompt === null ? [] : [`User said: ${opts.prompt}`]),
    `You said: ${opts.response}`,
  ].join("\n");
  const res = await opts.fetch(CHAT_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: opts.model,
      temperature: 0.3,
      // Cyrillic runs about two characters per token, so the token budget is half the character budget.
      max_tokens: Math.floor(opts.maxChars / 2) + 500,
      messages: [
        { role: "system", content: SYSTEM_PROMPT.replace("{max_chars}", String(opts.maxChars)) },
        {
          role: "user",
          content: `Generate your response in language code '${opts.language}' (ISO 639-1 format).\n\nConversation context:\n${context}`,
        },
      ],
    }),
    signal: AbortSignal.any([opts.signal, AbortSignal.timeout(opts.timeoutMs)]),
  });
  if (!res.ok) throw new Error(`summary request failed: HTTP ${String(res.status)}`);
  const parsed = ChatResponseSchema.safeParse(await res.json());
  if (!parsed.success) throw new Error("summary response malformed");
  const first = parsed.data.choices[0];
  if (first === undefined) throw new Error("summary response malformed");
  return first.message.content.trim();
}

export async function renderSpoken(opts: {
  readonly mode: VoiceMode;
  readonly summarizer: ((prompt: string | null, response: string, signal: AbortSignal) => Promise<string>) | null;
  readonly turn: TurnText;
  readonly maxChars: number;
  readonly entrySignal: AbortSignal;
}): Promise<{ text: string; note: string | null }> {
  const verbatim = (): string => trimAtSentence(stripMarkdown(opts.turn.response), opts.maxChars);
  if (opts.mode === "verbatim") return { text: verbatim(), note: null };
  if (opts.summarizer === null) return { text: verbatim(), note: "summary unavailable, spoke verbatim" };
  try {
    const summary = await opts.summarizer(opts.turn.prompt, opts.turn.response, opts.entrySignal);
    return { text: trimAtSentence(summary, opts.maxChars), note: null };
  } catch (err) {
    // A timeout and an operator abort both surface as AbortError; only the entry signal tells them apart.
    if (opts.entrySignal.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    return { text: verbatim(), note: `summary failed: ${msg}, spoke verbatim` };
  }
}
