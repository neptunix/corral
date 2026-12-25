import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const HOOK = path.join(import.meta.dirname, "..", "scripts", "gateway-title-hook.mjs");

function run(input: string): { status: number | null; stdout: string } {
  const { status, stdout } = spawnSync(process.execPath, [HOOK, "local"], { input, encoding: "utf8" });
  return { status, stdout };
}

function titled(title: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", sessionTitle: title } });
}

describe("gateway title hook", () => {
  it("titles an untitled conversation with one line of at most 40 characters", () => {
    const { stdout, status } = run(JSON.stringify({ prompt: "  what is\n\nrunning 🙂 " + "x".repeat(60) }));
    expect(status).toBe(0);
    expect(stdout).toBe(titled("local · what is running 🙂 " + "x".repeat(22)));
  });

  it("does not need the transcript", () => {
    const input = JSON.stringify({ prompt: "hi", transcript_path: "/repo/path/missing.jsonl" });
    expect(run(input)).toEqual({ status: 0, stdout: titled("local · hi") });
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
});
