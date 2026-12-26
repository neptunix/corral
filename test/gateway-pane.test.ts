import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { classifyPane, readScreen } from "../server/gateway/pane.ts";
import { paneProcesses, type PaneProcesses } from "../server/herdr.ts";

const DIR = "/repo/gateway";
const ENV = { id: "local", label: "local", kind: "local", claudeConfigDirs: [], spawnCommand: "claude", repos: {} } as const;

async function fixture(name: string): Promise<PaneProcesses> {
  const stdout = readFileSync(path.join(import.meta.dirname, "fixtures/gateway", name), "utf8");
  const p = await paneProcesses(ENV, "w1:p1", () => Promise.resolve({ stdout, stderr: "" }));
  if (p === null) throw new Error("fixture parsed as a missing pane");
  return p;
}

const one = (argv: readonly string[], cwd: string): PaneProcesses => ({ shellPid: 1, processes: [{ pid: 2, argv, cwd }] });

describe("classifyPane", () => {
  it("is the gateway when the server runs in the folder", async () => {
    expect(classifyPane(await fixture("process-info-running.json"), DIR)).toEqual({ kind: "gateway", serverPid: 52083 });
  });

  it("is foreign for a session with --remote-control in the folder", () => {
    expect(classifyPane(one(["claude", "--remote-control"], DIR), DIR)).toEqual({ kind: "foreign" });
  });

  it("is foreign for a server in another folder", async () => {
    expect(classifyPane(await fixture("process-info-running.json"), "/repo/other")).toEqual({ kind: "foreign" });
  });

  it("is a shell when only the shell is in the folder", async () => {
    expect(classifyPane(await fixture("process-info-shell.json"), DIR)).toEqual({ kind: "shell" });
  });

  it("is foreign for a shell elsewhere", async () => {
    expect(classifyPane(await fixture("process-info-shell.json"), "/repo/other")).toEqual({ kind: "foreign" });
  });

  it("is foreign for another program in the folder", () => {
    expect(classifyPane(one(["vim"], DIR), DIR)).toEqual({ kind: "foreign" });
  });

  it("is gone without a pane", () => {
    expect(classifyPane(null, DIR)).toEqual({ kind: "gone" });
  });

  it("is unknown without processes", () => {
    expect(classifyPane({ shellPid: 1, processes: [] }, DIR)).toEqual({ kind: "unknown" });
  });
});

describe("readScreen", () => {
  const screen = (name: string): string => readFileSync(path.join(import.meta.dirname, "fixtures/gateway", name), "utf8");

  it.each([
    ["screen-trust.txt", "trust"],
    ["screen-running.txt", "running"],
    ["screen-running-first.txt", "running"],
  ])("reads %s as %s", (name, expected) => {
    expect(readScreen(screen(name))).toBe(expected);
  });

  it.each(["", "user@host gateway % ls\nCapacity: planning\n"])("reads %j as other", (text) => {
    expect(readScreen(text)).toBe("other");
  });
});
