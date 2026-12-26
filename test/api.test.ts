import { StreamFrameSchema } from "@shared/board-schema.ts";
import type { BoardState } from "@shared/board-schema.ts";
import { emptyDiagnostics } from "@shared/diagnostics-schema.ts";
import type { AttentionMap, Snapshot } from "@shared/schema";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { z } from "zod";

import { ENVIRONMENTS } from "../environments.ts";
import { createApi } from "../server/api.ts";
import type { Poller } from "../server/poller.ts";
import { createStorage } from "../server/storage.ts";

const snap: Snapshot = {
  envs: { "work-local": { reachable: true } },
  sessions: [{ env: "work-local", paneId: "w1-1", status: "working", agent: "claude", cwd: "/x", tab: "t", workspace: "w", sessionId: null, recap: null, recapAt: null, recapStatus: null, recapSource: null, statusline: null, statuslineStatus: null, claudeStatus: null, waitingFor: null, remoteControl: null, registryStatus: null, claudeName: null, claudeNameUserSet: null }],
};
const poller: Poller = {
  getSnapshot: () => snap,
  getAttention: () => ({}), getRegistryUpdatedAt: () => new Map(),
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  onSnapshot: () => () => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  pollOnce: async () => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  refreshEnv: async () => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  runClaudeSweepOnce: async () => {},
  applyRegistry: () => undefined,
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  start: () => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  stop: () => {},
};
const okRead = async () => ({ text: "", ctxPct: null, model: null, sessionName: null });

describe("api", () => {
  let tmpDir: string;
  beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "api-test-")); });
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }); });

  it("enriches attached-session live data with recap + statusline and emits accounts", async () => {
    // Arrange: a board with one task linked to (env,paneId) that resolves to a live row carrying a
    // statusline with an account.
    const liveSnapshot: Snapshot = {
      envs: { "work-local": { reachable: true } },
      sessions: [{
        env: "work-local", paneId: "w1-1", status: "working", agent: "claude", cwd: "/c",
        tab: "t", workspace: "w", sessionId: "sid", recap: "did X", recapAt: 5,
        recapStatus: "ok", recapSource: null, statusline: { v: 1, captured_at: 9, session_id: "sid",
          account: { uuid: "u1", email: "a@b.c", org: "O", tier: "t" }, model: "Opus", model_id: null,
          ctx: { pct: 42, tokens: null, window: null }, cost: { usd: null, lines_added: null, lines_removed: null },
          rate: { five_hour: { used_percentage: 31, resets_at: 1 }, seven_day: null }, effort: null,
          thinking: null, cc_version: null }, statuslineStatus: "ok",
        claudeStatus: null, waitingFor: null, remoteControl: null, registryStatus: null, claudeName: null, claudeNameUserSet: null,
      }],
    };
    const app = createApi({
      poller: { ...poller, getSnapshot: () => liveSnapshot },
      envs: ENVIRONMENTS,
      storage: createStorage(tmpDir),
    });
    await app.request("/api/boards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: "Test" }) });
    const { id: tid } = await (await app.request("/api/boards/test/tasks", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "T", status: "todo" }),
    })).json() as { id: string };
    await app.request(`/api/boards/test/tasks/${tid}/attach`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ env: "work-local", paneId: "w1-1" }),
    });

    const state = await (await app.request("/api/state?board=test")).json() as BoardState;
    const enrichedLive = state.tasks[0]?.sessions[0]?.live;
    expect(enrichedLive?.recap).toBe("did X");
    expect(enrichedLive?.model).toBe("Opus");
    expect(enrichedLive?.ctxPct).toBe("42");
    expect(state.accounts[0]?.fiveHour?.used_percentage).toBe(31);
  });

  it("GET /api/stream with no board sends frames the client's StreamFrameSchema parses, carrying attention", async () => {
    // The no-board stream used to send a bare Snapshot, which the client's schema
    // rejects — every frame dropped, attention feed + badge frozen on the Unassigned view.
    const attention: AttentionMap = {
      "work-local:w1-1": { state: "blocked", since: 100, sessionName: "s", lastLines: "", captured: false },
    };
    const res = await createApi({ poller: { ...poller, getAttention: () => attention }, envs: ENVIRONMENTS })
      .request("/api/stream");
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
    expect(dataLine).toBeDefined();
    const frame: unknown = JSON.parse(dataLine!.slice("data:".length).trim());
    const parsed = StreamFrameSchema.safeParse(frame);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.attention).toEqual(attention);
      expect("board" in parsed.data).toBe(false); // the no-board frame is the GlobalState shape
    }
  });

  it("GET /api/stream opts out of reverse-proxy response buffering", async () => {
    // A proxy buffering responses (nginx's default `proxy_buffering on`) forwards only FULL buffers
    // and holds the trailing partial one — which is exactly where an SSE frame's terminating blank
    // line sits. EventSource cannot dispatch a frame without that blank line, so the client renders
    // nothing until the NEXT poll tick pushes enough bytes to flush the tail: a board blank for a
    // whole poll interval. Measured on a proxied deployment: the server wrote the complete
    // 12738-byte frame in 4 ms, 12116 bytes reached the browser, and the tail carrying the
    // terminator was withheld. This header is the documented opt-out.
    const res = await createApi({ poller, envs: ENVIRONMENTS }).request("/api/stream");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    await res.body?.cancel();
  });

  it("GET /api/state?board= returns a payload the board view's StreamFrameSchema accepts", async () => {
    // The client seeds the board from this endpoint on mount so a cold start does not hang on a
    // single SSE frame. That seed is worth something only while this payload stays shape-identical
    // to a board FRAME: if it drifted to anything StreamFrameSchema parses as a GlobalState, the
    // board view would ignore it (it keys on `board` being present) and the fallback would silently
    // do nothing — the exact failure mode it exists to prevent.
    const app = createApi({ poller, envs: ENVIRONMENTS, storage: createStorage(tmpDir) });
    await app.request("/api/boards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label: "Test" }) });
    const res = await app.request("/api/state?board=test");
    expect(res.status).toBe(200);
    const parsed = StreamFrameSchema.safeParse(await res.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) expect("board" in parsed.data).toBe(true);
  });

  it("GET /api/state returns the snapshot", async () => {
    const res = await createApi({ poller, envs: ENVIRONMENTS }).request("/api/state");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(snap);
  });

  it("GET /read validates the env", async () => {
    const res = await createApi({ poller, envs: ENVIRONMENTS, read: okRead }).request("/api/sessions/bogus/w1-1/read");
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation");
  });

  it("GET /read validates the paneId format", async () => {
    const res = await createApi({ poller, envs: ENVIRONMENTS, read: okRead }).request("/api/sessions/work-local/bad%20id!/read");
    expect(res.status).toBe(400);
  });

  it("GET /read returns the pane buffer", async () => {
    const read = vi.fn(async () => ({ text: "hi", ctxPct: "5", model: "Opus", sessionName: "s" }));
    const res = await createApi({ poller, envs: ENVIRONMENTS, read }).request("/api/sessions/work-local/w1-1/read?lines=20");
    expect(await res.json()).toEqual({ text: "hi", ctxPct: "5", model: "Opus", sessionName: "s" });
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ id: "work-local" }), "w1-1", 20);
  });
});

describe("POST Content-Type guard", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), "corral-ct-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  const json = JSON.stringify({ label: "Test" });
  const bodyless = "/api/boards/t/tasks/t_aaaaaaa/sessions/work-local/w1:p1/close";

  it("refuses text/plain with a 415 on a board create and creates nothing", async () => {
    const storage = createStorage(dir);
    const app = createApi({ poller, envs: ENVIRONMENTS, storage });
    const res = await app.request("/api/boards", { method: "POST", headers: { "Content-Type": "text/plain" }, body: json });
    expect(res.status).toBe(415);
    expect((await res.json()).error.code).toBe("unsupported_media_type");
    expect(storage.getAllBoards()).toHaveLength(0);
  });

  it("refuses text/plain on a task create and adds no task", async () => {
    const storage = createStorage(dir);
    const app = createApi({ poller, envs: ENVIRONMENTS, storage });
    await app.request("/api/boards", { method: "POST", headers: { "Content-Type": "application/json" }, body: json });
    const res = await app.request("/api/boards/test/tasks", {
      method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ title: "T", status: "todo" }),
    });
    expect(res.status).toBe(415);
    expect(storage.getBoard("test")?.tasks).toHaveLength(0);
  });

  it("refuses a missing Content-Type", async () => {
    const storage = createStorage(dir);
    const app = createApi({ poller, envs: ENVIRONMENTS, storage });
    const res = await app.request("/api/boards", { method: "POST", body: json });
    expect(res.status).toBe(415);
    expect(storage.getAllBoards()).toHaveLength(0);
  });

  it("accepts application/json with parameters, any case", async () => {
    const storage = createStorage(dir);
    const app = createApi({ poller, envs: ENVIRONMENTS, storage });
    const res = await app.request("/api/boards", { method: "POST", headers: { "Content-Type": "Application/JSON; charset=utf-8" }, body: json });
    expect(res.status).toBe(201);
    expect(storage.getAllBoards()).toHaveLength(1);
  });

  it("refuses a bodyless POST without the header and lets one with it through to the handler", async () => {
    const app = createApi({ poller, envs: ENVIRONMENTS, storage: createStorage(dir) });
    expect((await app.request(bodyless, { method: "POST" })).status).toBe(415);
    const ok = await app.request(bodyless, { method: "POST", headers: { "Content-Type": "application/json" } });
    expect(ok.status).not.toBe(415);
  });

  it("leaves the multipart upload route to its own Origin gate", async () => {
    const app = createApi({ poller, envs: ENVIRONMENTS, allowedOrigins: ["http://localhost:5173"], uploadRoot: dir });
    const fd = new FormData();
    fd.append("file", new File([new Uint8Array([1])], "a.png", { type: "image/png" }));
    const res = await app.request("/api/envs/work-local/uploads", { method: "POST", headers: { origin: "http://localhost:5173" }, body: fd });
    expect(res.status).toBe(200);
  });

  it("does not exempt a near-miss path", async () => {
    const app = createApi({ poller, envs: ENVIRONMENTS, allowedOrigins: ["http://localhost:5173"], uploadRoot: dir });
    const res = await app.request("/api/envs/work-local/uploads/x", { method: "POST", body: json });
    expect(res.status).toBe(415);
  });

  it("does not touch GET", async () => {
    const res = await createApi({ poller, envs: ENVIRONMENTS }).request("/api/health", { headers: { "Content-Type": "text/plain" } });
    expect(res.status).toBe(200);
  });
});

describe("view=recent", () => {
  let tmpDir: string;
  beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "api-recent-")); });
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }); });

  const post = (body: unknown): RequestInit => ({
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  async function setup(stub: Poller = poller) {
    const storage = createStorage(tmpDir);
    const app = createApi({ poller: stub, envs: ENVIRONMENTS, storage });
    await app.request("/api/boards", post({ label: "Test" }));
    const { id } = z.object({ id: z.string() }).parse(
      await (await app.request("/api/boards/test/tasks", post({ title: "T", status: "todo" }))).json());
    await app.request(`/api/boards/test/tasks/${id}/attach`, post({ env: "work-local", paneId: "w1-1" }));
    return { app, storage, id };
  }

  async function firstFrame(app: ReturnType<typeof createApi>, url: string): Promise<unknown> {
    const res = await app.request(url);
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes("\n\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    const line = text.split("\n").find((l) => l.startsWith("data:"));
    const frame: unknown = JSON.parse(line!.slice("data:".length));
    expect(StreamFrameSchema.safeParse(frame).success).toBe(true);
    return frame;
  }

  it("without a board carries recent cards and waiting counts", async () => {
    const { app, id } = await setup();
    const frame = StreamFrameSchema.parse(await firstFrame(app, "/api/stream?view=recent"));
    expect(frame.waitingByBoard).toEqual({ test: 0 });
    expect(frame.recent?.map((c) => [c.boardId, c.boardLabel, c.task.id])).toEqual([["test", "Test", id]]);
  });

  const registryTime = 9_000_000_000_000;
  const blocked: Poller = {
    ...poller,
    getSnapshot: () => ({ ...snap, sessions: snap.sessions.map((s) => ({ ...s, status: "blocked" })) }),
    getRegistryUpdatedAt: () => new Map([["work-local:w1-1", registryTime]]),
  };
  const attentionAt = (since: number): Poller => ({
    ...blocked,
    getAttention: () => ({ "work-local:w1-1": { state: "blocked", since, sessionName: null, lastLines: "", captured: false } }),
  });

  it.each([
    ["registry", blocked, registryTime],
    ["attention", attentionAt(registryTime + 1), registryTime + 1],
  ])("feeds live state and the %s time into the frame", async (_name, stub, expected) => {
    const { app } = await setup(stub);
    const global = StreamFrameSchema.parse(await firstFrame(app, "/api/stream?view=recent"));
    const board = StreamFrameSchema.parse(await firstFrame(app, "/api/stream?view=recent&board=test"));
    expect(global.waitingByBoard).toEqual({ test: 1 });
    expect(board.waitingByBoard).toEqual({ test: 1 });
    expect(global.recent?.[0]?.activityAtMs).toBe(expected);
  });

  it("with a board adds only the waiting counts to the board frame", async () => {
    const { app } = await setup();
    const plain = await firstFrame(app, "/api/stream?board=test");
    const frame = await firstFrame(app, "/api/stream?view=recent&board=test");
    expect(frame).toEqual({ ...z.record(z.string(), z.unknown()).parse(plain), waitingByBoard: { test: 0 } });
  });

  it("leaves frames without the parameter as they were", async () => {
    const { app } = await setup();
    const global = await firstFrame(app, "/api/stream");
    const board = z.record(z.string(), z.unknown()).parse(await firstFrame(app, "/api/stream?board=test"));
    expect(global).toEqual({ unassigned: [], envs: snap.envs, attention: {}, accounts: [], diagnostics: emptyDiagnostics() });
    expect(Object.keys(board).sort()).toEqual(["accounts", "attention", "board", "diagnostics", "envs", "tasks", "unassigned"]);
  });

  it("GET /api/state?view=recent returns the stream's frame", async () => {
    const { app } = await setup();
    for (const query of ["view=recent", "view=recent&board=test"]) {
      const state: unknown = await (await app.request(`/api/state?${query}`)).json();
      expect(state).toEqual(await firstFrame(app, `/api/stream?${query}`));
    }
  });

  it("reads the boards once per frame", async () => {
    const { app, storage } = await setup();
    const spy = vi.spyOn(storage, "getAllBoards");
    for (const url of ["/api/state?view=recent", "/api/state?view=recent&board=test", "/api/state?board=test"]) {
      spy.mockClear();
      await app.request(url);
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });
});
