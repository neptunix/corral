import type { SessionRow, Snapshot } from "@shared/schema";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import { createApi } from "../server/api.ts";
import type { Poller } from "../server/poller.ts";
import { createStorage } from "../server/storage.ts";

const SID = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";
const env: HerdrEnv = { id: "local", label: "local", kind: "local", claudeConfigDirs: [], spawnCommand: "claude", repos: {} };
const json = { "Content-Type": "application/json" };

let tmpDir: string;
beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "close-fresh-")); });
afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }); });

function row(sessionId: string): SessionRow {
  return {
    env: "local", paneId: "w1:p1", tabId: "w1:t1", workspaceId: "w1", status: "working", agent: "claude", cwd: "/repo/path",
    tab: "t", workspace: "w", sessionId, recap: null, recapAt: null, recapStatus: null, recapSource: null,
    statusline: null, statuslineStatus: null, claudeStatus: null, waitingFor: null,
    remoteControl: null, registryStatus: null, claudeName: null, claudeNameUserSet: null,
  };
}

async function setup(snapshotRows: SessionRow[], listFresh: () => Promise<SessionRow[]>) {
  const snapshot: Snapshot = { envs: { local: { reachable: true } }, sessions: snapshotRows };
  const idle = (): Promise<void> => Promise.resolve();
  const poller: Poller = {
    getSnapshot: () => snapshot, getAttention: () => ({}), getRegistryUpdatedAt: () => new Map(), onSnapshot: () => () => undefined,
    pollOnce: idle, refreshEnv: idle, runClaudeSweepOnce: idle,
    applyRegistry: () => undefined, start: () => undefined, stop: () => undefined,
  };
  const storage = createStorage(tmpDir);
  const closePaneFn = vi.fn(() => Promise.resolve());
  const app = createApi({ poller, envs: [env], storage, listFresh, closePaneFn, closeDeferMs: 60_000 });
  await app.request("/api/boards", { method: "POST", headers: json, body: JSON.stringify({ label: "T" }) });
  await storage.withBoard("t", (b) => {
    if (b === null) return { board: null, result: undefined };
    const link = { env: "local", paneId: "w1:p1", tabId: "w1:t1", tabLabel: "x", workspaceId: "w1", workspaceLabel: "c", name: "x-a", cwdSnapshot: "/repo/path", sessionId: SID };
    const task = { id: "t_aaaaaaa", title: "x", description: "", status: "todo", priority: null, sessions: [link], createdAt: 1, updatedAt: 1, log: [] };
    return { board: { ...b, tasks: [task] }, result: undefined };
  });
  const close = async (query = "") => {
    const res = await app.request(`/api/boards/t/tasks/t_aaaaaaa/sessions/local/w1:p1/close${query}`, { method: "POST", headers: json });
    return { status: res.status, body: await res.json() as unknown };
  };
  return { close, closePaneFn, log: () => storage.getBoard("t")?.tasks[0]?.log ?? [] };
}

describe("POST close — fresh listing", () => {
  it.each([
    { name: "another session holds the pane", rows: () => Promise.resolve([row(OTHER)]), status: 409, code: "pane_reused" },
    { name: "the pane is gone", rows: () => Promise.resolve([]), status: 404, code: "no_live_pane" },
    { name: "the listing throws", rows: () => Promise.reject(new Error("unreachable")), status: 502, code: "listing_failed" },
  ])("refuses when $name, despite a matching snapshot", async ({ rows, status, code }) => {
    const t = await setup([row(SID)], rows);

    expect(await t.close()).toMatchObject({ status, body: { error: { code } } });
    expect(t.closePaneFn).not.toHaveBeenCalled();
    expect(t.log()).toHaveLength(0);
  });

  it("closes on a fresh match even when the snapshot is stale", async () => {
    const t = await setup([row(OTHER)], () => Promise.resolve([row(SID)]));

    expect((await t.close()).status).toBe(200);
    expect(t.closePaneFn).toHaveBeenCalledWith(env, "w1:p1");
  });

  it("makes no listing call for a deferred close", async () => {
    const listFresh = vi.fn(() => Promise.resolve([row(SID)]));
    const t = await setup([row(SID)], listFresh);

    expect((await t.close("?deferred=1")).status).toBe(200);
    expect(listFresh).not.toHaveBeenCalled();
  });
});
