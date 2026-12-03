import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import type { ExecFn } from "../server/herdr.ts";
import { extractTurn, readTurn } from "../server/voice/turn-text.ts";

type Block = Record<string, unknown>;
const text = (t: string): Block => ({ type: "text", text: t });
const thinking: Block = { type: "thinking", thinking: "t" };
const toolUse: Block = { type: "tool_use", id: "tu", name: "Read", input: {} };
const toolResult: Block = { type: "tool_result", tool_use_id: "tu", content: "x" };

function asst(id: string, blocks: Block[], stop: string | null = "end_turn", extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: "assistant", isSidechain: false, message: { id, model: "m", stop_reason: stop, content: blocks }, ...extra });
}
function user(content: string | Block[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: "user", isSidechain: false, isMeta: false, message: { role: "user", content }, ...extra });
}
const tail = (...lines: string[]): string => lines.join("\n");

describe("extractTurn", () => {
  it("joins text blocks across lines sharing message.id", () => {
    const r = extractTurn(tail(user("hi"), asst("msg_1", [text("one")]), asst("msg_1", [text("two")])));
    expect(r).toEqual({ kind: "reply", turn: { messageId: "msg_1", response: "one\ntwo", prompt: "hi" } });
  });

  it("ignores tool_use and thinking blocks", () => {
    expect(extractTurn(tail(asst("msg_1", [thinking, text("done")])))).toMatchObject({ kind: "reply", turn: { response: "done" } });
    expect(extractTurn(tail(asst("msg_1", [text("done"), toolUse])))).toEqual({ kind: "incomplete", lastAssistantId: "msg_1" });
  });

  it.each([
    ["a block with no type", { text: "stray" }],
    ["a block whose text is a number", { type: "text", text: 7 }],
  ])("%s costs only that block, not the line or the final message", (_name, bad) => {
    const r = extractTurn(tail(user("q"), asst("msg_1", [text("old")]), asst("msg_2", [bad, text("final")])));
    expect(r).toMatchObject({ kind: "reply", turn: { messageId: "msg_2", response: "final" } });
  });

  it("prompt skips tool_result user records", () => {
    const r = extractTurn(tail(user("real"), asst("msg_1", [toolUse], "tool_use"), user([toolResult]), asst("msg_2", [text("ok")])));
    expect(r).toMatchObject({ kind: "reply", turn: { messageId: "msg_2", prompt: "real" } });
  });

  it("prompt from block content with image ignores the image", () => {
    const r = extractTurn(tail(user([text("look"), { type: "image", source: {} }]), asst("msg_1", [text("seen")])));
    expect(r).toMatchObject({ kind: "reply", turn: { prompt: "look" } });
  });

  it("prompt null when not in tail", () => {
    const r = extractTurn(tail(asst("msg_1", [text("hello")])));
    expect(r).toEqual({ kind: "reply", turn: { messageId: "msg_1", response: "hello", prompt: null } });
  });

  it("awaiting with previous assistant id when a newer prompt has no reply", () => {
    expect(extractTurn(tail(user("a"), asst("msg_1", [text("x")]), user("b")))).toEqual({ kind: "awaiting", lastAssistantId: "msg_1" });
    expect(extractTurn(tail(user("a")))).toEqual({ kind: "awaiting", lastAssistantId: null });
  });

  it("incomplete when the last assistant line is tool_use or stop_reason is not end_turn", () => {
    expect(extractTurn(tail(user("a"), asst("msg_1", [text("x"), toolUse], "tool_use")))).toEqual({ kind: "incomplete", lastAssistantId: "msg_1" });
    expect(extractTurn(tail(asst("msg_1", [text("x")], null)))).toEqual({ kind: "incomplete", lastAssistantId: "msg_1" });
    expect(extractTurn(tail(asst("msg_1", [text("x")], "tool_use")))).toEqual({ kind: "incomplete", lastAssistantId: "msg_1" });
  });

  it("decides finish from the last line of the final id, not the first", () => {
    const done = extractTurn(tail(asst("msg_1", [text("a")], null), asst("msg_1", [text("b")], "end_turn")));
    expect(done).toMatchObject({ kind: "reply", turn: { response: "a\nb" } });
    const cut = extractTurn(tail(asst("msg_1", [text("a")], "end_turn"), asst("msg_1", [toolUse], "tool_use")));
    expect(cut).toEqual({ kind: "incomplete", lastAssistantId: "msg_1" });
  });

  it("incomplete when the final message has no text", () => {
    expect(extractTurn(tail(asst("msg_1", [thinking])))).toEqual({ kind: "incomplete", lastAssistantId: "msg_1" });
  });

  it("unreadable on empty/garbage tail", () => {
    expect(extractTurn("")).toEqual({ kind: "unreadable" });
    expect(extractTurn("not json\n{broken\n[1,2]\n42")).toEqual({ kind: "unreadable" });
    expect(extractTurn(JSON.stringify({ type: "last-prompt", lastPrompt: "x" }))).toEqual({ kind: "unreadable" });
  });

  it("bash-input and command-message records are not prompts", () => {
    const r = extractTurn(
      tail(
        user("real"),
        user("<bash-input>ls</bash-input>"),
        user("  <command-message>go</command-message>"),
        user([text("<system-reminder>ctx</system-reminder>")]),
        user("<local-command-stderr>e</local-command-stderr>"),
        asst("msg_1", [text("ok")]),
      ),
    );
    expect(r).toMatchObject({ kind: "reply", turn: { prompt: "real" } });
    expect(extractTurn(tail(asst("msg_1", [text("ok")]), user("<command-name>/x</command-name>")))).toMatchObject({ kind: "reply" });
  });

  it("ignores sidechain, compact-summary, synthetic and local-command records", () => {
    const synthetic = JSON.stringify({ type: "assistant", message: { id: "msg_syn", model: "<synthetic>", stop_reason: "end_turn", content: [text("synthetic")] } });
    const r = extractTurn(
      tail(
        user("real"),
        asst("msg_1", [text("answer")]),
        asst("msg_side", [text("side")], "end_turn", { isSidechain: true }),
        synthetic,
        user("summary", { isCompactSummary: true }),
        user("meta", { isMeta: true }),
        user("<local-command-stdout>out</local-command-stdout>"),
        user("<local-command-caveat>c</local-command-caveat>"),
      ),
    );
    expect(r).toEqual({ kind: "reply", turn: { messageId: "msg_1", response: "answer", prompt: "real" } });
  });

  it("does not mistake an api-request-blob echo for the final assistant message", () => {
    const blob = JSON.stringify({ type: "api-request-blob", message: { id: "msg_blob", role: "assistant", content: [text("echo")] } });
    const r = extractTurn(tail(user("q"), asst("msg_1", [text("real")]), blob));
    expect(r).toMatchObject({ kind: "reply", turn: { messageId: "msg_1", response: "real" } });
  });

  it("reads the synthetic fixture", () => {
    const fixture = readFileSync(path.join(import.meta.dirname, "fixtures", "voice-transcript.jsonl"), "utf8");
    expect(extractTurn(fixture)).toEqual({
      kind: "reply",
      turn: { messageId: "msg_2", response: "Added a retry.\nIt tries three times.", prompt: "Keep it small." },
    });
  });
});

describe("readTurn", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function envWith(content: string | null): { env: HerdrEnv; sessionId: string } {
    const configDir = mkdtempSync(path.join(os.tmpdir(), "corral-vt-"));
    dirs.push(configDir);
    const sessionId = randomUUID();
    const project = path.join(configDir, "projects", "proj");
    mkdirSync(project, { recursive: true });
    if (content !== null) writeFileSync(path.join(project, `${sessionId}.jsonl`), content);
    const env: HerdrEnv = { id: "l", label: "L", kind: "local", claudeConfigDirs: [configDir], spawnCommand: "claude", repos: {} };
    return { env, sessionId };
  }

  it("reads the final reply from a local transcript", async () => {
    const { env, sessionId } = envWith(tail(user("q"), asst("msg_1", [text("a")])));
    expect(await readTurn(env, sessionId)).toMatchObject({ kind: "reply", turn: { messageId: "msg_1" } });
  });

  it("logs a failed read with the session id and message, never content", async () => {
    const remote: HerdrEnv = { id: "r", label: "R", kind: "remote", sshHost: "h", socket: "~/s", herdrBin: "~/h", claudeConfigDirs: ["~/c"], spawnCommand: "claude", repos: {} };
    const sessionId = randomUUID();
    const exec: ExecFn = (_file, args) =>
      args.some((a) => a.startsWith("tail "))
        ? Promise.reject(new Error("ssh dropped"))
        : Promise.resolve({ stdout: `~/c/projects/p/${sessionId}.jsonl\n`, stderr: "" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await readTurn(remote, sessionId, exec)).toEqual({ kind: "unreadable" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(sessionId);
    expect(String(warn.mock.calls[0]?.[0])).toContain("ssh dropped");
    warn.mockRestore();
  });

  it("unreadable when there is no transcript, an empty one, or the lookup throws", async () => {
    const none = envWith(null);
    expect(await readTurn(none.env, none.sessionId)).toEqual({ kind: "unreadable" });
    const empty = envWith("");
    expect(await readTurn(empty.env, empty.sessionId)).toEqual({ kind: "unreadable" });
  });

  it("unreadable when reading the tail throws", async () => {
    const remote: HerdrEnv = { id: "r", label: "R", kind: "remote", sshHost: "h", socket: "~/s", herdrBin: "~/h", claudeConfigDirs: ["~/c"], spawnCommand: "claude", repos: {} };
    const sessionId = randomUUID();
    const exec: ExecFn = (_file, args) =>
      args.some((a) => a.startsWith("tail "))
        ? Promise.reject(new Error("ssh dropped"))
        : Promise.resolve({ stdout: `~/c/projects/p/${sessionId}.jsonl\n`, stderr: "" });
    expect(await readTurn(remote, sessionId, exec)).toEqual({ kind: "unreadable" });
  });
});
