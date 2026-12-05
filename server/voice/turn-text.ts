import { z } from "zod";

import type { HerdrEnv } from "../../environments.ts";
import type { ExecFn } from "../herdr.ts";
import { findTranscript, readTail } from "../transcript.ts";

export interface TurnText {
  readonly messageId: string;
  readonly response: string;
  readonly prompt: string | null;
}
export type TurnRead =
  | { readonly kind: "reply"; readonly turn: TurnText }
  | { readonly kind: "awaiting"; readonly lastAssistantId: string | null }
  | { readonly kind: "incomplete"; readonly lastAssistantId: string }
  | { readonly kind: "unreadable" };

const WRAPPER_TAGS = [
  "<command-name>",
  "<command-message>",
  "<command-args>",
  "<local-command-stdout>",
  "<local-command-stderr>",
  "<local-command-caveat>",
  "<bash-input>",
  "<bash-stdout>",
  "<bash-stderr>",
  "<system-reminder>",
] as const;

// Unmodelled keys are stripped, not rejected: a transcript line carries dozens we never read.
// A malformed block decays to {} so it alone is lost, not the whole line.
const lineSchema = z.object({
  type: z.string(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  message: z
    .object({
      id: z.string().optional(),
      model: z.string().optional(),
      stop_reason: z.string().nullish(),
      content: z.union([z.string(), z.array(z.object({ type: z.string().optional(), text: z.string().optional() }).catch({}))]).optional(),
    })
    .optional(),
});
type Line = z.infer<typeof lineSchema>;

function parseLines(tail: string): Line[] {
  const out: Line[] = [];
  for (const raw of tail.split("\n")) {
    const text = raw.trim();
    if (!text) continue;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      continue;
    }
    const parsed = lineSchema.safeParse(json);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function textOf(line: Line): string {
  const content = line.message?.content;
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  return content
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("\n");
}

function hasToolUse(line: Line): boolean {
  const content = line.message?.content;
  return Array.isArray(content) && content.some((b) => b.type === "tool_use");
}

function promptOf(line: Line): string | null {
  if (line.type !== "user" || line.isMeta === true) return null;
  const text = textOf(line);
  if (text.trim() === "") return null;
  const head = text.trimStart();
  return WRAPPER_TAGS.some((tag) => head.startsWith(tag)) ? null : text;
}

// Select by top-level type only: api-request-blob records echo a `message` but are not turns.
function isTurnLine(line: Line): boolean {
  if (line.type !== "assistant" && line.type !== "user") return false;
  if (line.isSidechain === true || line.isCompactSummary === true) return false;
  return !(line.type === "assistant" && (line.message?.model === "<synthetic>" || line.message?.id === undefined));
}

export function extractTurn(tail: string): TurnRead {
  const lines = parseLines(tail).filter(isTurnLine);

  let lastAssistant = -1;
  let lastPrompt = -1;
  lines.forEach((line, i) => {
    if (line.type === "assistant") lastAssistant = i;
    else if (promptOf(line) !== null) lastPrompt = i;
  });
  const final = lines[lastAssistant];
  const finalId = final?.message?.id;
  if (final === undefined || finalId === undefined) {
    return lastPrompt >= 0 ? { kind: "awaiting", lastAssistantId: null } : { kind: "unreadable" };
  }
  if (lastPrompt > lastAssistant) return { kind: "awaiting", lastAssistantId: finalId };

  // One logical message spans several lines sharing message.id; the reply is all their text.
  const response = lines
    .filter((l) => l.type === "assistant" && l.message?.id === finalId)
    .map(textOf)
    .filter((t) => t !== "")
    .join("\n");
  if (final.message?.stop_reason !== "end_turn" || hasToolUse(final) || response === "") {
    return { kind: "incomplete", lastAssistantId: finalId };
  }

  const promptLine = lines[lastPrompt];
  const prompt = promptLine === undefined ? null : promptOf(promptLine);
  return { kind: "reply", turn: { messageId: finalId, response, prompt } };
}

export async function readTurn(env: HerdrEnv, sessionId: string, exec?: ExecFn): Promise<TurnRead> {
  try {
    const file = await findTranscript(env, sessionId, exec);
    if (file === null) return { kind: "unreadable" };
    return extractTurn(await readTail(env, file, exec));
  } catch (err) {
    console.warn(`[voice] transcript read failed for ${sessionId}: ${err instanceof Error ? err.message : String(err)}`);
    return { kind: "unreadable" };
  }
}
