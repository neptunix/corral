import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import { createApi } from "../server/api.ts";
import type { LiveConversation } from "../server/gateway/conversations.ts";
import { createGatewayManager, type GatewayManager } from "../server/gateway/manager.ts";
import type { GatewayConversationIo } from "../server/gateway/routes.ts";
import type { PaneProcesses } from "../server/herdr.ts";
import type { Poller } from "../server/poller.ts";
import { GatewayStatusSchema } from "../shared/gateway-schema.ts";

const DIR = "/repo/gateway";
const SID = "00000000-0000-4000-8000-000000000001";
const ENVS: readonly HerdrEnv[] = [
  { id: "local", label: "local", kind: "local", claudeConfigDirs: ["/cfg/a"], spawnCommand: "claude", repos: {} },
  {
    id: "far", label: "far", kind: "remote", sshHost: "host", socket: "/s", herdrBin: "herdr",
    claudeConfigDirs: [], spawnCommand: "claude", repos: {},
  },
];
const CONVERSATION: LiveConversation = { pid: 201, sessionId: SID, title: "First", busy: false, url: null };

const shell: PaneProcesses = { shellPid: 1, processes: [{ pid: 1, argv: ["zsh"], cwd: DIR }] };
const server: PaneProcesses = { shellPid: 1, processes: [{ pid: 7, argv: ["claude", "remote-control"], cwd: DIR }] };

const poller: Poller = {
  getSnapshot: () => ({ envs: {}, sessions: [] }),
  getAttention: () => ({}),
  onSnapshot: () => () => undefined,
  pollOnce: () => Promise.resolve(),
  refreshEnv: () => Promise.resolve(),
  runClaudeSweepOnce: () => Promise.resolve(),
  applyRegistry: () => undefined,
  start: () => undefined,
  stop: () => undefined,
};

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "gateway-routes-")); });
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A real manager over a fake herdr; `on` adopts a running server. */
async function harness(on: boolean) {
  const statePath = path.join(root, "gateway.json");
  if (on) writeFileSync(statePath, JSON.stringify({ enabled: true, env: "local", name: "box", paneId: "w1:p1" }));
  const world = { pane: server, ignoresInterrupt: false, clock: 1_000_000, ended: [] as string[] };
  const gateway: GatewayManager = createGatewayManager({
    envs: ENVS, statePath, hostname: "host-name", port: 8787,
    now: () => world.clock,
    sleep: (ms) => { world.clock += ms; return Promise.resolve(); },
    writeFolder: () => Promise.resolve(DIR),
    herdr: {
      paneProcesses: () => Promise.resolve(world.pane),
      readVisible: () => Promise.resolve(""),
      workspaceCreate: () => Promise.resolve({ workspaceId: "w2", rootTabId: "w2:t1", rootPaneId: "w2:p1" }),
      paneRun: () => Promise.resolve(),
      paneInterrupt: () => { if (!world.ignoresInterrupt) world.pane = shell; return Promise.resolve(); },
      closePane: () => Promise.resolve(),
    },
  });
  await gateway.init();
  const io: GatewayConversationIo = {
    list: vi.fn<GatewayConversationIo["list"]>(() => Promise.resolve([CONVERSATION])),
    end: vi.fn<GatewayConversationIo["end"]>((_ref, sid) => {
      if (sid !== SID) return Promise.resolve("not_found");
      world.ended.push(sid);
      return Promise.resolve("ended");
    }),
  };
  const app = createApi({ poller, envs: ENVS, gateway, gatewayConversations: io });
  return { app, io, world };
}

const post = (body: unknown): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const statusOf = async (res: Response) => {
  expect(res.status).toBe(200);
  const json: unknown = await res.json();
  expect(JSON.stringify(json)).not.toContain('"pid"');
  return GatewayStatusSchema.parse(json);
};
const endPath = (sid: string): string => `/api/gateway/conversations/${sid}/end`;
const listed = { sessionId: SID, title: "First", busy: false, url: null };

describe("gateway routes", () => {
  it("reports the status with the server's conversations", async () => {
    const { app, io } = await harness(true);
    const status = await statusOf(await app.request("/api/gateway"));
    expect(status).toMatchObject({ enabled: true, env: "local", conversations: [listed] });
    expect(io.list).toHaveBeenCalledWith({ configDirs: ["/cfg/a"], dir: DIR, serverPid: 7 });
  });

  it("lists nothing while off", async () => {
    const { app, io } = await harness(false);
    const status = await statusOf(await app.request("/api/gateway"));
    expect(status).toMatchObject({ enabled: false, phase: "off", conversations: [] });
    expect(io.list).not.toHaveBeenCalled();
  });

  it("keeps the status when the listing fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { app, io } = await harness(true);
    vi.mocked(io.list).mockRejectedValue(new Error("ps failed"));
    expect((await statusOf(await app.request("/api/gateway"))).conversations).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("turns on, with the name trimmed", async () => {
    const { app } = await harness(false);
    const res = await app.request("/api/gateway", post({ enabled: true, env: "local", name: "  desk " }));
    expect(await statusOf(res)).toMatchObject({ enabled: true, name: "desk", phase: "starting", paneId: "w2:p1" });
  });

  it("ends a conversation", async () => {
    const { app, world } = await harness(true);
    await statusOf(await app.request(endPath(SID), post({})));
    expect(world.ended).toEqual([SID]);
  });

  it.each([
    ["invalid JSON", "{"],
    ["an unknown key", { on: true }],
    ["a mistyped flag", { enabled: "yes" }],
    ["a blank name", { name: "   " }],
    ["a long name", { name: "x".repeat(97) }],
    ["a remote environment", { enabled: true, env: "far" }],
  ])("answers 400 to %s", async (_what, body) => {
    const { app } = await harness(false);
    const res = await app.request("/api/gateway", post(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "validation" } });
  });

  it.each([
    ["a sid that is not a uuid", "nope", {}],
    ["a body with keys", SID, { force: true }],
  ])("refuses to end with %s", async (_what, sid, body) => {
    const { app, io } = await harness(true);
    expect((await app.request(endPath(sid), post(body))).status).toBe(400);
    expect(io.end).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown conversation", true, "00000000-0000-4000-8000-000000000002"],
    ["no running server", false, SID],
  ])("answers 404 for %s", async (_what, on, sid) => {
    const { app } = await harness(on);
    expect((await app.request(endPath(sid), post({}))).status).toBe(404);
  });

  it("answers 409 to an environment change while on", async () => {
    const { app } = await harness(true);
    const res = await app.request("/api/gateway", post({ env: "far" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: { code: "conflict", message: "turn the gateway off to change its environment" },
    });
  });

  it("answers 409 to a refused stop", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { app, world } = await harness(true);
    world.pane = { shellPid: 1, processes: [] };
    const res = await app.request("/api/gateway", post({ enabled: false }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "conflict", message: "herdr does not answer" } });
  });

  it.each([
    ["/api/gateway", undefined],
    ["/api/gateway", post({})],
    [endPath(SID), post({})],
  ])("answers 503 without a manager (%s)", async (url, init) => {
    const app = createApi({ poller, envs: ENVS });
    expect((await app.request(url, init)).status).toBe(503);
  });

  it.each(["/api/gateway", endPath(SID)])("keeps the API guards on POST %s", async (url) => {
    const { app, io } = await harness(true);
    expect((await app.request(url, { method: "POST", body: "{}" })).status).toBe(415);
    const rebound = { method: "POST", body: "{}", headers: { "Content-Type": "application/json", Host: "evil.example" } };
    expect((await app.request(url, rebound)).status).toBe(403);
    expect(io.end).not.toHaveBeenCalled();
  });
});
