import { describe, expect, it } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import { classifyPane } from "../server/gateway/pane.ts";
import { paneInterrupt, paneProcesses, readVisible, type ExecFn } from "../server/herdr.ts";

const ENV: HerdrEnv = { id: "local", label: "local", kind: "local", claudeConfigDirs: [], spawnCommand: "claude", repos: {} };
const out = (stdout: string): ExecFn => () => Promise.resolve({ stdout, stderr: "" });
// defaultExec's rejection carries the child's stderr inside the message.
const fail = (stderr: string): ExecFn => () => Promise.reject(new Error(`Command failed: herdr\n${stderr}`));
const info = (processes: unknown): string => JSON.stringify({ result: { process_info: { shell_pid: 1, foreground_processes: processes } } });

function recorder(stdout: string): { calls: (readonly string[])[]; exec: ExecFn } {
  const calls: (readonly string[])[] = [];
  return { calls, exec: (_file, args) => { calls.push(args); return Promise.resolve({ stdout, stderr: "" }); } };
}

describe("paneProcesses", () => {
  it("asks for the pane's processes", async () => {
    const r = recorder(info([]));
    await expect(paneProcesses(ENV, "w1:p1", r.exec)).resolves.toEqual({ shellPid: 1, processes: [] });
    expect(r.calls).toEqual([["pane", "process-info", "--pane", "w1:p1"]]);
  });

  it("is null for a missing pane", async () => {
    const exec = fail('{"error":{"code":"pane_not_found","message":"pane not found"}}');
    await expect(paneProcesses(ENV, "w1:p1", exec)).resolves.toBeNull();
  });

  it("throws on any other failure", async () => {
    await expect(paneProcesses(ENV, "w1:p1", fail("connection refused"))).rejects.toThrow("connection refused");
  });

  it("throws on an unexpected shape", async () => {
    await expect(paneProcesses(ENV, "w1:p1", out('{"result":{}}'))).rejects.toThrow();
  });

  it("reads a process without argv as an empty list", async () => {
    const p = await paneProcesses(ENV, "w1:p1", out(info([{ pid: 2, cwd: "/repo/path" }])));
    expect(p?.processes).toEqual([{ pid: 2, argv: [], cwd: "/repo/path" }]);
  });

  it("tolerates processes without a directory or argv beside the server", async () => {
    const p = await paneProcesses(ENV, "w1:p1", out(info([
      { pid: 2, argv: ["claude", "remote-control"], cwd: "/repo/path" },
      { pid: 3, argv: ["a"], cwd: null },
      { pid: 4, argv: ["b"] },
      { pid: 5, argv: null, cwd: "/repo/path" },
    ])));
    expect(p?.processes.slice(1)).toEqual([
      { pid: 3, argv: ["a"], cwd: "" }, { pid: 4, argv: ["b"], cwd: "" }, { pid: 5, argv: [], cwd: "/repo/path" },
    ]);
    expect(classifyPane(p, "/repo/path")).toEqual({ kind: "gateway", serverPid: 2 });
  });
});

describe("pane keys and screen", () => {
  it("interrupts with Ctrl+C", async () => {
    const r = recorder("");
    await paneInterrupt(ENV, "w1:p1", r.exec);
    expect(r.calls).toEqual([["pane", "send-keys", "w1:p1", "ctrl+c"]]);
  });

  it("reads the visible screen untrimmed", async () => {
    const r = recorder("  top\n\n");
    await expect(readVisible(ENV, "w1:p1", r.exec)).resolves.toBe("  top\n\n");
    expect(r.calls).toEqual([["pane", "read", "w1:p1", "--source", "visible"]]);
  });
});
