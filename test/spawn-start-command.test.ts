import { START_COMMAND_MAX } from "@shared/board-schema";
import type { Snapshot } from "@shared/schema";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ENVIRONMENTS } from "../environments.ts";
import { createApi } from "../server/api.ts";
import type { Poller } from "../server/poller.ts";
import type { SpawnOpts } from "../server/spawn.ts";
import { createStorage } from "../server/storage.ts";

const snap: Snapshot = { envs: { "work-local": { reachable: true } }, sessions: [] };
const poller: Poller = {
  getSnapshot: () => snap,
  getAttention: () => ({}), getRegistryUpdatedAt: () => new Map(),
  onSnapshot: () => () => undefined,
  pollOnce: async () => undefined,
  refreshEnv: async () => undefined,
  runClaudeSweepOnce: async () => undefined,
  applyRegistry: () => undefined,
  start: () => undefined,
  stop: () => undefined,
};

async function makeBoardAndTask(app: ReturnType<typeof createApi>): Promise<string> {
  await app.request("/api/boards", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label: "Test" }),
  });
  const { id } = await (await app.request("/api/boards/test/tasks", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Refactor the API", status: "todo" }),
  })).json() as { id: string };
  return id;
}

describe("POST spawn with a startCommand", () => {
  let tmpDir: string;
  let seen: SpawnOpts[];
  beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "spawn-start-command-")); seen = []; });
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }); });

  function app() {
    return createApi({
      poller, envs: ENVIRONMENTS, storage: createStorage(tmpDir),
      briefRoot: path.join(tmpDir, "briefs"),
      spawn: async (opts) => {
        seen.push(opts);
        return {
          paneId: "w1:p2", tabId: "t2", workspaceId: "ws1", workspaceLabel: "repo",
          tabLabel: "refactor-the-api-a", cwdSnapshot: "/repo", idempotent: false,
        };
      },
    });
  }

  it("writes a remote start command over ssh, verbatim, and hands spawn the remote path", async () => {
    const writes: { name: string; text: string }[] = [];
    const a = createApi({
      poller, envs: ENVIRONMENTS, storage: createStorage(tmpDir),
      briefRoot: path.join(tmpDir, "briefs"),
      writeRemote: (_env, o) => {
        writes.push({ name: o.name, text: new TextDecoder().decode(o.bytes) });
        return Promise.resolve("/remote/tmp/corral-upload.abc/brief.md");
      },
      spawn: async (opts) => {
        seen.push(opts);
        return {
          paneId: "w1:p2", tabId: "t2", workspaceId: "ws1", workspaceLabel: "repo",
          tabLabel: "refactor-the-api-a", cwdSnapshot: "/repo", idempotent: false,
        };
      },
    });
    const tid = await makeBoardAndTask(a);
    const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-remote", repo: "repo", startCommand: "/plan" }),
    });
    expect(res.status).toBe(200);
    expect(writes).toEqual([{ name: "brief.md", text: "/plan" }]);
    expect(seen[0]?.briefPath).toBe("/remote/tmp/corral-upload.abc/brief.md");
    expect(seen[0]?.briefFallback).not.toContain("handoff");
  });

  it("rejects startCommand and brief sent together", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: "hi", startCommand: "/plan" }),
    });
    expect(res.status).toBe(400);
    const err = await res.json() as { error: { message: string } };
    expect(err.error.message).toContain("not both");
    expect(seen).toHaveLength(0);
  });

  it("writes the start command byte-for-byte, with no preamble", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", startCommand: "/plan" }),
    });
    const p = seen[0]?.briefPath;
    if (p === undefined) throw new Error("expected briefPath");
    expect(readFileSync(p, "utf8")).toBe("/plan");
  });

  it("still prepends the preamble to a plain brief", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: "Continue." }),
    });
    const p = seen[0]?.briefPath;
    if (p === undefined) throw new Error("expected briefPath");
    expect(readFileSync(p, "utf8")).toContain("corral_whoami");
  });

  it("hands spawn a start-command-specific fallback, not the handoff wording", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", startCommand: "/plan" }),
    });
    expect(seen[0]?.briefFallback).toBeDefined();
    expect(seen[0]?.briefFallback).not.toContain("handoff");
  });

  it("accepts a start command at the board's own cap and refuses one past it", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    const post = (startCommand: string) => a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", startCommand }),
    });
    expect((await post(`/${"x".repeat(START_COMMAND_MAX - 1)}`)).status).toBe(200);
    expect((await post(`/${"x".repeat(START_COMMAND_MAX)}`)).status).toBe(400);
  });

  it("rejects a whitespace-only start command and one beginning with a dash", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    for (const startCommand of ["   ", "--continue", "- /plan"]) {
      const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ env: "work-local", repo: "repo", startCommand }),
      });
      expect(res.status, startCommand).toBe(400);
    }
    expect(seen).toHaveLength(0);
  });
});
