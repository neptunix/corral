import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const HOOK = path.join(import.meta.dirname, "..", "scripts", "gateway-title-hook.mjs");

function run(input: string): { status: number | null; stdout: string } {
  const { status, stdout } = spawnSync(process.execPath, [HOOK, "local"], { input, encoding: "utf8" });
  return { status, stdout };
}

function titled(title: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", sessionTitle: title } });
}

const root = mkdtempSync(path.join(os.tmpdir(), "gateway-title-"));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

function withTranscript(name: string, ...lines: object[]): string {
  const file = path.join(root, name);
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return JSON.stringify({ prompt: "hi", transcript_path: file });
}

describe("gateway title hook", () => {
  it("titles an untitled conversation with one line of at most 40 characters", () => {
    const { stdout, status } = run(JSON.stringify({ prompt: "  what is\n\nrunning 🙂 " + "x".repeat(60) }));
    expect(status).toBe(0);
    expect(stdout).toBe(titled("local · what is running 🙂 " + "x".repeat(22)));
  });

  it.each([
    { name: "a titled conversation", input: JSON.stringify({ prompt: "hi", session_title: "mine" }) },
    { name: "broken JSON", input: "{" },
    { name: "empty input", input: "" },
    { name: "null", input: "null" },
    { name: "no message", input: "{}" },
    { name: "a blank message", input: JSON.stringify({ prompt: " \n " }) },
  ])("stays silent on $name", ({ input }) => {
    expect(run(input)).toEqual({ status: 0, stdout: "" });
  });

  it("keeps the name the transcript already holds", () => {
    const input = withTranscript("named.jsonl", { type: "custom-title", customTitle: "mine" });
    expect(run(input)).toEqual({ status: 0, stdout: "" });
  });

  it("is not fooled by a message that quotes a title line", () => {
    const input = withTranscript("quoted.jsonl", { type: "user", message: { content: '"type":"custom-title"' } });
    expect(run(input)).toEqual({ status: 0, stdout: titled("local · hi") });
  });

  it("titles a conversation whose transcript does not exist yet", () => {
    const input = JSON.stringify({ prompt: "hi", transcript_path: path.join(root, "missing.jsonl") });
    expect(run(input)).toEqual({ status: 0, stdout: titled("local · hi") });
  });
});
