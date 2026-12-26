import type { Snapshot } from "@shared/schema";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BRIEF_MAX_BYTES } from "../config.ts";
import { ENVIRONMENTS } from "../environments.ts";
import { createApi } from "../server/api.ts";
import { composeBrief } from "../server/brief.ts";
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

describe("POST spawn with a brief", () => {
  let tmpDir: string;
  let seen: SpawnOpts[];
  beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "spawn-brief-")); seen = []; });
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

  it("writes the brief and hands spawn a path, not the text", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: "Continue the refactor." }),
    });
    expect(res.status).toBe(200);
    const briefPath = seen[0]?.briefPath;
    expect(typeof briefPath).toBe("string");
    if (briefPath === undefined) throw new Error("expected briefPath");
    expect(path.dirname(briefPath)).toBe(path.join(tmpDir, "briefs")); // the injected root, not $CORRAL_HOME
    const written = readFileSync(briefPath, "utf8");
    expect(written).toContain("corral_whoami");
    expect(written).toContain("Continue the refactor.");
  });

  it("spawns without a briefPath when no brief is sent", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo" }),
    });
    expect(seen[0]?.briefPath).toBeUndefined();
  });

  it("rejects an over-cap brief with 413 and does not spawn", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: "x".repeat(20000) }),
    });
    expect(res.status).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it("accepts a brief landing exactly at the cap and rejects one byte more", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    const overhead = composeBrief("").length; // preamble + two newlines, all ASCII (1 byte per char)
    const atCap = "x".repeat(BRIEF_MAX_BYTES - overhead);
    const ok = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: atCap }),
    });
    expect(ok.status).toBe(200);
    const over = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: `${atCap}y` }),
    });
    expect(over.status).toBe(413);
    expect(seen).toHaveLength(1); // only the at-cap brief spawned — the cap charges the preamble too
  });

  it("writes a remote brief over ssh and hands spawn the remote path", async () => {
    const writes: { host: string; name: string; text: string }[] = [];
    const a = createApi({
      poller, envs: ENVIRONMENTS, storage: createStorage(tmpDir),
      briefRoot: path.join(tmpDir, "briefs"),
      writeRemote: (env, o) => {
        writes.push({ host: env.sshHost, name: o.name, text: new TextDecoder().decode(o.bytes) });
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
      body: JSON.stringify({ env: "work-remote", repo: "repo", brief: "hi" }),
    });
    expect(res.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.name).toBe("brief.md");
    expect(writes[0]?.text).toBe(composeBrief("hi"));
    expect(seen[0]?.briefPath).toBe("/remote/tmp/corral-upload.abc/brief.md");
    expect(existsSync(path.join(tmpDir, "briefs"))).toBe(false); // nothing written on this host
  });

  it("fails the spawn with 500 and does not spawn when the remote write fails", async () => {
    const a = createApi({
      poller, envs: ENVIRONMENTS, storage: createStorage(tmpDir),
      writeRemote: () => Promise.reject(new Error("remote write failed (ssh exit 255)")),
      spawn: async (opts) => { seen.push(opts); throw new Error("must not spawn"); },
    });
    const tid = await makeBoardAndTask(a);
    const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-remote", repo: "repo", brief: "hi" }),
    });
    expect(res.status).toBe(500);
    expect(seen).toHaveLength(0);
  });

  it("still allows a brief-less spawn into a remote environment", async () => {
    const a = app();
    const tid = await makeBoardAndTask(a);
    const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-remote", repo: "repo" }),
    });
    expect(res.status).toBe(200);
  });
});

describe("brief file cleanup after spawn", () => {
  let tmpDir: string;
  let seen: SpawnOpts[];
  beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "spawn-brief-cleanup-")); seen = []; });
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }); });

  // Regression guard for the "leaks one brief file per spawn" finding: a long-lived server used to
  // never unlink a brief, so disk use grew by one file per spawn for the process's whole life. The
  // brief must be gone shortly after ITS spawn settles — not kept around indefinitely, and not deleted
  // so early that it races the pane's shell still reading `$(cat <path>)` (server/spawn.ts Step 4:
  // `pane run` resolves once the command is handed to the pty, not once the shell has executed it).
  it("keeps the brief file at response time, then removes it after the bounded delay", async () => {
    const a = createApi({
      poller, envs: ENVIRONMENTS, storage: createStorage(tmpDir),
      briefRoot: path.join(tmpDir, "briefs"),
      briefCleanupDelayMs: 20,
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
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: "Continue the refactor." }),
    });
    expect(res.status).toBe(200);
    const briefPath = seen[0]?.briefPath;
    if (briefPath === undefined) throw new Error("expected briefPath");
    expect(existsSync(briefPath)).toBe(true); // still there the instant the route responds
    // Poll rather than sleeping a multiple of briefCleanupDelayMs: the margin is a guess that either
    // flakes under load or pads the run.
    await vi.waitFor(() => { expect(existsSync(briefPath)).toBe(false); }); // gone once the grace window passed
  });

  it("still cleans up the brief file when the spawn attempt fails", async () => {
    const a = createApi({
      poller, envs: ENVIRONMENTS, storage: createStorage(tmpDir),
      briefRoot: path.join(tmpDir, "briefs"),
      briefCleanupDelayMs: 5,
      spawn: async (opts) => {
        seen.push(opts);
        throw new Error("spawn: pane run failed: boom");
      },
    });
    const tid = await makeBoardAndTask(a);
    const res = await a.request(`/api/boards/test/tasks/${tid}/spawn`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", repo: "repo", brief: "Continue the refactor." }),
    });
    expect(res.status).toBe(500);
    const briefPath = seen[0]?.briefPath;
    if (briefPath === undefined) throw new Error("expected briefPath");
    await vi.waitFor(() => { expect(existsSync(briefPath)).toBe(false); });
  });
});
