import type { SessionRow, Snapshot } from "@shared/schema";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import { createApi } from "../server/api.ts";
import { createFleetRestore } from "../server/fleet-restore.ts";
import type { Poller } from "../server/poller.ts";
import { createResumeGuard } from "../server/resume-guard.ts";
import type { SpawnOpts, SpawnResult } from "../server/spawn.ts";
import { createStorage } from "../server/storage.ts";

const SID = "11111111-2222-3333-4444-555555555555";
const env: HerdrEnv = { id: "local", label: "local", kind: "local", claudeConfigDirs: [], spawnCommand: "claude", repos: {} };
const spawned: SpawnResult = {
  paneId: "w1:p9", tabId: "w1:t9", workspaceId: "w1", workspaceLabel: "c",
  tabLabel: "x-a", cwdSnapshot: "/repo/path", idempotent: false,
};
const json = { "Content-Type": "application/json" };

let tmpDir: string;
beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "resume-route-")); });
afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }); });

function liveRow(paneId: string, sessionId: string): SessionRow {
  return {
    env: "local", paneId, tabId: "w1:t9", workspaceId: "w1", status: "working", agent: "claude", cwd: "/repo/path",
    tab: "t", workspace: "w", sessionId, recap: null, recapAt: null, recapStatus: null, recapSource: null,
    statusline: null, statuslineStatus: null, claudeStatus: null, waitingFor: null,
    remoteControl: null, registryStatus: null, claudeName: null, claudeNameUserSet: null,
  };
}

async function setup(over?: {
  listFresh?: () => Promise<SessionRow[]>;
  spawn?: (o: SpawnOpts) => Promise<SpawnResult>;
  sessionCwd?: () => Promise<string | null>;
}) {
  const snapshot: Snapshot = { envs: { local: { reachable: true } }, sessions: [] };
  const idle = (): Promise<void> => Promise.resolve();
  const poller: Poller = {
    getSnapshot: () => snapshot, getAttention: () => ({}), getRegistryUpdatedAt: () => new Map(), onSnapshot: () => () => undefined,
    pollOnce: idle, refreshEnv: idle, runClaudeSweepOnce: idle,
    applyRegistry: () => undefined, start: () => undefined, stop: () => undefined,
  };
  const storage = createStorage(tmpDir);
  const guard = createResumeGuard();
  const spawn = vi.fn(over?.spawn ?? (() => Promise.resolve(spawned)));
  const app = createApi({
    poller, envs: [env], storage, spawn, resumeGuard: guard,
    listFresh: over?.listFresh ?? (() => Promise.resolve(snapshot.sessions)),
    sessionCwd: over?.sessionCwd ?? (() => Promise.resolve("/repo/path")),
    closePaneFn: () => Promise.resolve(),
    closeDeferMs: 0,
  });
  await app.request("/api/boards", { method: "POST", headers: json, body: JSON.stringify({ label: "T" }) });
  await storage.withBoard("t", (b) => {
    if (b === null) return { board: null, result: undefined };
    const link = { env: "local", paneId: "w1:p1", tabId: "w1:t1", tabLabel: "x", workspaceId: "w1", workspaceLabel: "c", name: "x-a", cwdSnapshot: "/repo/path", sessionId: SID };
    const task = { id: "t_aaaaaaa", title: "x", description: "", status: "todo", priority: null, sessions: [link], createdAt: 1, updatedAt: 1, log: [] };
    return { board: { ...b, tasks: [task] }, result: undefined };
  });
  const base = "/api/boards/t/tasks/t_aaaaaaa/sessions/local";
  const resume = async (body?: string, paneId = "w1:p1") => {
    const res = await app.request(`${base}/${paneId}/resume`, { method: "POST", headers: json, ...(body === undefined ? {} : { body }) });
    return { status: res.status, body: await res.json() as unknown };
  };
  return { app, base, resume, spawn, guard, snapshot };
}

describe("POST resume — Remote Control", () => {
  it("passes remoteControl through only when asked", async () => {
    const on = await setup();
    expect((await on.resume(JSON.stringify({ remoteControl: true }))).status).toBe(200);
    expect(on.spawn.mock.calls[0]?.[0].remoteControl).toBe(true);
    on.guard.release("local", SID);
    await on.resume(JSON.stringify({ remoteControl: false }), "w1:p9");
    expect(on.spawn.mock.calls[1]?.[0].remoteControl).toBeUndefined();
  });

  it.each(['{"remoteControl":"yes"}', "{nope"])("400s on a bad body %s without spawning", async (body) => {
    const t = await setup();
    const res = await t.resume(body);
    expect(res).toMatchObject({ status: 400, body: { error: { code: "validation" } } });
    expect(t.spawn).not.toHaveBeenCalled();
    expect(t.guard.isHeld("local", SID)).toBe(false);
  });
});

describe("POST resume — guard", () => {
  it("409s a session that is live in the fresh listing and releases the key", async () => {
    const t = await setup({ listFresh: () => Promise.resolve([liveRow("w1:p5", SID)]) });
    expect(await t.resume()).toMatchObject({ status: 409, body: { error: { code: "already_live" } } });
    expect(t.spawn).not.toHaveBeenCalled();
    expect(t.guard.isHeld("local", SID)).toBe(false);
  });

  it("502s when the listing throws and releases the key", async () => {
    const t = await setup({ listFresh: () => Promise.reject(new Error("unreachable")) });
    expect(await t.resume()).toMatchObject({ status: 502, body: { error: { code: "listing_failed" } } });
    expect(t.spawn).not.toHaveBeenCalled();
    expect(t.guard.isHeld("local", SID)).toBe(false);
  });

  it("spawns once for two parallel requests", async () => {
    const t = await setup();
    const results = await Promise.all([t.resume(), t.resume()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body).toMatchObject({ error: { code: "resume_in_progress" } });
    expect(t.spawn).toHaveBeenCalledTimes(1);
  });

  it("releases the key when spawn fails, so a retry spawns", async () => {
    let calls = 0;
    const t = await setup({
      spawn: () => { calls += 1; return calls === 1 ? Promise.reject(new Error("boom")) : Promise.resolve(spawned); },
    });
    expect((await t.resume()).status).toBe(502);
    expect((await t.resume()).status).toBe(200);
  });

  it("falls back to the stored cwd when the transcript read throws", async () => {
    const t = await setup({ sessionCwd: () => Promise.reject(new Error("no transcript")) });
    expect((await t.resume()).status).toBe(200);
    expect(t.spawn.mock.calls[0]?.[0].cwd).toBe("/repo/path");
  });

  it.each(["", "?deferred=1"])("releases the key after a successful close%s", async (query) => {
    const t = await setup();
    await t.resume();
    t.snapshot.sessions = [liveRow("w1:p9", SID)];
    const closed = await t.app.request(`${t.base}/w1:p9/close${query}`, { method: "POST", headers: json });
    expect(closed.status).toBe(200);
    await vi.waitFor(() => { expect(t.guard.isHeld("local", SID)).toBe(false); });
    t.snapshot.sessions = []; // the closed pane leaves the listing
    expect((await t.resume(undefined, "w1:p9")).status).toBe(200);
    expect(t.spawn).toHaveBeenCalledTimes(2);
  });

  it("refuses a session that fleet restore just resumed", async () => {
    const t = await setup();
    const restore = createFleetRestore({
      envs: [env], mirrorFilePath: "/unused", resumeGuard: t.guard,
      spawn: () => Promise.resolve(spawned),
      listFn: () => Promise.resolve([]),
      sessionCwdFn: () => Promise.resolve("/repo/path"),
      readMirrorFn: () => ({
        version: 1,
        envs: { local: { updatedAt: 1, pendingRestore: true, pendingIds: [], sessions: [{ sessionId: SID, name: "x-a", cwd: "/repo/path", workspaceLabel: "c" }] } },
      }),
    });
    await restore.run({});
    expect(await t.resume()).toMatchObject({ status: 409, body: { error: { code: "resume_in_progress" } } });
    expect(t.spawn).not.toHaveBeenCalled();
  });
});
