import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SOURCE = path.join(import.meta.dirname, "..", "scripts", "gateway-title-hook.mjs");

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "gateway-title-"));
  copyFileSync(SOURCE, path.join(root, "title-hook.mjs"));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function run(input: string): { status: number | null; stdout: string } {
  const { status, stdout } = spawnSync(process.execPath, [path.join(root, "title-hook.mjs"), "local"], { input, encoding: "utf8" });
  return { status, stdout };
}
const message = (over: object = {}): string => JSON.stringify({ session_id: "s1", prompt: "hi", ...over });

function titled(title: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", sessionTitle: title } });
}

describe("gateway title hook", () => {
  it("titles an untitled conversation with one line of at most 40 characters", () => {
    const { stdout, status } = run(message({ prompt: "  what is\n\nrunning 🙂 " + "x".repeat(60) }));
    expect(status).toBe(0);
    expect(stdout).toBe(titled("local · what is running 🙂 " + "x".repeat(22)));
  });

  it.each([
    { name: "a titled conversation", input: message({ session_title: "mine" }) },
    { name: "broken JSON", input: "{" },
    { name: "empty input", input: "" },
    { name: "null", input: "null" },
    { name: "no message", input: message({ prompt: undefined }) },
    { name: "no session id", input: message({ session_id: undefined }) },
    { name: "a blank message", input: message({ prompt: " \n " }) },
  ])("stays silent on $name", ({ input }) => {
    expect(run(input)).toEqual({ status: 0, stdout: "" });
  });

  it("titles each conversation once: a rename survives a server restart", () => {
    expect(run(message()).stdout).toBe(titled("local · hi"));
    expect(run(message({ prompt: "more" }))).toEqual({ status: 0, stdout: "" });
    expect(run(message({ session_id: "s2" })).stdout).toBe(titled("local · hi"));
    expect(run(message())).toEqual({ status: 0, stdout: "" });
  });

  it("remembers a conversation that already had a title", () => {
    run(message({ session_title: "mine" }));
    expect(run(message())).toEqual({ status: 0, stdout: "" });
  });

  it("stays silent when it cannot remember", () => {
    mkdirSync(path.join(root, "titled"));
    expect(run(message())).toEqual({ status: 0, stdout: "" });
  });
});
