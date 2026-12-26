import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import { createGatewayManager, GatewayRefusal, type GatewayManager } from "../server/gateway/manager.ts";
import type { PaneProcesses } from "../server/herdr.ts";

const DIR = "/repo/gateway";
const screenOf = (name: string): string => readFileSync(path.join(import.meta.dirname, "fixtures/gateway", name), "utf8");
const RUNNING = screenOf("screen-running.txt");
const TRUST = screenOf("screen-trust.txt");

const local = (id: string): HerdrEnv => ({ id, label: id, kind: "local", claudeConfigDirs: [], spawnCommand: "claude", repos: {} });
const REMOTE: HerdrEnv = {
  id: "far", label: "far", kind: "remote", sshHost: "host", socket: "/s", herdrBin: "herdr",
  claudeConfigDirs: [], spawnCommand: "claude", repos: {},
};

const shell: PaneProcesses = { shellPid: 1, processes: [{ pid: 1, argv: ["zsh"], cwd: DIR }] };
const gateway: PaneProcesses = { shellPid: 1, processes: [{ pid: 7, argv: ["claude", "remote-control"], cwd: DIR }] };
const foreign: PaneProcesses = { shellPid: 1, processes: [{ pid: 9, argv: ["vim"], cwd: DIR }] };

let root: string;
let statePath: string;
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  root = mkdtempSync(path.join(os.tmpdir(), "gateway-manager-"));
  statePath = path.join(root, "gateway.json");
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const saved = (): unknown => JSON.parse(readFileSync(statePath, "utf8"));
const store = (s: object): void => {
  writeFileSync(statePath, JSON.stringify({ enabled: true, env: "local", name: "box", paneId: "w1:p1", ...s }));
};

function fake(envs: readonly HerdrEnv[] = [local("local"), local("other"), REMOTE]) {
  const world = {
    clock: 1_000_000,
    pane: gateway as PaneProcesses | null,
    screen: RUNNING,
    down: false,
    ignoresInterrupt: false,
    created: 0,
    unwritable: false,
    typed: [] as { pane: string; line: string }[],
    interrupted: [] as string[],
    closed: [] as string[],
    folders: [] as string[],
    stateWhenTyping: [] as unknown[],
  };
  const answer = <T>(value: () => T): Promise<T> =>
    world.down ? Promise.reject(new Error("connection refused")) : Promise.resolve(value());
  const make = (): GatewayManager => createGatewayManager({
    envs,
    statePath,
    hostname: "host-name.local",
    port: 8787,
    now: () => world.clock,
    sleep: (ms) => { world.clock += ms; return Promise.resolve(); },
    writeFolder: (name) => {
      if (world.unwritable) return Promise.reject(new Error("read-only folder"));
      world.folders.push(name);
      return Promise.resolve(DIR);
    },
    herdr: {
      paneProcesses: () => answer(() => world.pane),
      readVisible: () => answer(() => world.screen),
      workspaceCreate: (_env, cwd, label) => answer(() => {
        expect([cwd, label]).toEqual([DIR, "corral gateway"]);
        world.created += 1;
        world.pane = shell;
        return { workspaceId: "w2", rootTabId: "w2:t1", rootPaneId: `w2:p${String(world.created)}` };
      }),
      paneRun: (env, paneId, line) => answer(() => {
        world.typed.push({ pane: `${env.id}:${paneId}`, line });
        world.stateWhenTyping.push(saved());
      }),
      paneInterrupt: (env, paneId) => answer(() => {
        world.interrupted.push(`${env.id}:${paneId}`);
        if (!world.ignoresInterrupt) world.pane = shell;
      }),
      closePane: (env, paneId) => answer(() => { world.closed.push(`${env.id}:${paneId}`); world.pane = null; }),
    },
  });
  return { world, make };
}

/** A manager over a stored, enabled gateway whose pane was not launched by this process. */
async function adopted(pane: PaneProcesses | null, screen = RUNNING) {
  store({});
  const f = fake();
  f.world.pane = pane;
  f.world.screen = screen;
  const m = f.make();
  await m.init();
  return { ...f, m };
}

/** A manager that has just launched the server itself. */
async function launched() {
  const f = fake();
  const m = f.make();
  await m.configure({ enabled: true, env: "local" });
  return { ...f, m };
}

describe("supervision", () => {
  it("adopts a live gateway and types nothing", async () => {
    const { m, world } = await adopted(gateway);
    expect(m.status()).toMatchObject({ phase: "running", paneId: "w1:p1", nextAttemptAt: null, capacity: 8, conversations: [] });
    expect(m.server()).toEqual({ configDirs: local("local").claudeConfigDirs, dir: DIR, serverPid: 7 });
    expect(m.isHidden("local", "w1:p1")).toBe(true);
    expect(m.isHidden("other", "w1:p1")).toBe(false);
    expect([world.created, world.typed, world.folders]).toEqual([0, [], ["box"]]);
  });

  it("waits on the trust question", async () => {
    const { m } = await adopted(gateway, TRUST);
    expect(m.status().phase).toBe("waiting");
  });

  it("keeps the phase and counts no miss while herdr does not answer", async () => {
    const { m, world } = await adopted(gateway);
    world.down = true;
    world.pane = shell;
    await m.tick();
    await m.tick();
    expect(m.status()).toMatchObject({ phase: "running", detail: "herdr does not answer" });
    world.down = false;
    await m.tick();
    expect(world.typed).toEqual([]);
  });

  it("treats a pane without processes as no answer", async () => {
    const { m, world } = await adopted(gateway);
    world.pane = { shellPid: 1, processes: [] };
    await m.tick();
    expect(m.status()).toMatchObject({ phase: "running", detail: "herdr does not answer" });
  });

  it("is starting for 60 s after its own launch, whatever is in the pane", async () => {
    const { m, world } = await launched();
    world.screen = "one\n\ntwo\nthree\nfour\nfive\nsix\n\n";
    world.pane = gateway;
    world.clock += 59_000;
    await m.tick();
    expect(m.status()).toMatchObject({ phase: "starting", detail: "two\nthree\nfour\nfive\nsix", nextAttemptAt: null });
  });

  it("is not working on an unknown screen, without a restart", async () => {
    const { m, world } = await adopted(gateway, "Please log in\n");
    await m.tick();
    await m.tick();
    expect(m.status()).toMatchObject({ phase: "not_working", detail: "Please log in", nextAttemptAt: null });
    expect(world.typed).toEqual([]);
  });

  it("relaunches a shell in the same pane after two readings", async () => {
    const { m, world } = await adopted(shell);
    expect(world.typed).toEqual([]);
    await m.tick();
    expect(m.status()).toMatchObject({ phase: "not_working", paneId: "w1:p1" });
    expect(world.typed).toEqual([{ pane: "local:w1:p1", line: expect.stringContaining("claude remote-control") }]);
    expect([world.created, world.folders]).toEqual([0, ["box", "box"]]);
  });

  it.each([["gone", null], ["foreign", foreign]])("opens a new workspace when the pane is %s twice", async (_, pane) => {
    const { m, world } = await adopted(pane);
    expect(world.created).toBe(0);
    await m.tick();
    expect(m.status()).toMatchObject({ phase: "not_working", paneId: "w2:p1" });
    expect([world.created, world.typed.map((t) => t.pane)]).toEqual([1, ["local:w2:p1"]]);
  });

  it("needs the same miss twice", async () => {
    const { m, world } = await adopted(shell);
    world.pane = foreign;
    await m.tick();
    world.pane = shell;
    await m.tick();
    expect(world.typed).toEqual([]);
  });

  it("adopts its own pane after it looked foreign during the start", async () => {
    const { m, world } = await launched();
    world.pane = foreign;
    await m.tick();
    await m.tick();
    expect(m.isHidden("local", "w2:p1")).toBe(true);
    world.pane = gateway;
    await m.tick();
    expect(m.status().phase).toBe("running");
    expect(world.created).toBe(1);
  });

  it("launches a dying server at most once every 60 s", async () => {
    const { m, world } = await launched();
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const next = world.clock + 60_000;
      while (world.clock + 5000 < next) {
        world.clock += 5000;
        await m.tick();
        expect(m.status()).toMatchObject({ phase: "starting", nextAttemptAt: next });
      }
      world.clock = next;
      await m.tick();
      await m.tick();
      expect(world.typed).toHaveLength(attempt + 1);
    }
    expect(world.created).toBe(1);
  });

  it("saves the pane id before typing the launch line", async () => {
    const { world } = await launched();
    expect(world.stateWhenTyping).toEqual([{ enabled: true, env: "local", name: "host-name", paneId: "w2:p1" }]);
  });

  it("resolves init while herdr is down", async () => {
    store({});
    const { world, make } = fake();
    world.down = true;
    const m = make();
    await expect(m.init()).resolves.toBeUndefined();
    expect(m.status()).toMatchObject({ phase: "starting", detail: "herdr does not answer" });
    expect(m.isHidden("local", "w1:p1")).toBe(false);
    await m.tick();
    expect(warn.mock.calls).toEqual([[expect.stringContaining("connection refused")]]);
  });

  it("never touches a foreign pane and does not hide it", async () => {
    const { m, world } = await adopted(foreign);
    expect(m.isHidden("local", "w1:p1")).toBe(false);
    await m.configure({ enabled: false });
    expect([world.typed, world.interrupted, world.closed]).toEqual([[], [], []]);
  });

  it("leaves an adopted pane alone once it reads foreign", async () => {
    const { m, world } = await adopted(gateway);
    expect(m.isHidden("local", "w1:p1")).toBe(true);
    world.pane = foreign;
    await m.tick();
    expect(m.isHidden("local", "w1:p1")).toBe(false);
    expect(world.typed).toEqual([]);
    await m.tick();
    await m.configure({ enabled: false });
    expect(world.typed.map((t) => t.pane)).toEqual(["local:w2:p1"]);
    expect([...world.interrupted, ...world.closed]).not.toContain("local:w1:p1");
  });

  it("resolves init with an unwritable folder while on", async () => {
    store({});
    const { world, make } = fake();
    world.unwritable = true;
    await expect(make().init()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("read-only folder"));
  });

  it("leaves the folder alone on init while off", async () => {
    store({ enabled: false, paneId: null });
    const { world, make } = fake();
    await make().init();
    expect(world.folders).toEqual([]);
  });

  it("keeps the reason of a failed workspace create until the next attempt", async () => {
    const { world, make } = fake();
    world.down = true;
    const m = make();
    await m.configure({ enabled: true, env: "local" });
    const next = world.clock + 60_000;
    world.clock += 5000;
    await m.tick();
    expect(m.status()).toMatchObject({ phase: "starting", detail: "herdr does not answer", nextAttemptAt: next });
    expect(warn.mock.calls).toEqual([[expect.stringContaining("connection refused")]]);
  });

  it("ticks every 5 s between start and stop", async () => {
    vi.useFakeTimers();
    try {
      const { m, world } = await adopted(gateway);
      m.start();
      world.screen = TRUST;
      await vi.advanceTimersByTimeAsync(5000);
      expect(m.status().phase).toBe("waiting");
      m.stop();
      world.screen = RUNNING;
      await vi.advanceTimersByTimeAsync(5000);
      expect(m.status().phase).toBe("waiting");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("turning off", () => {
  const OFF = { enabled: false, env: "local", name: "box", paneId: null };

  it.each([["gone", null], ["foreign", foreign]])("forgets a %s pane", async (_, pane) => {
    const { m, world } = await adopted(pane);
    await expect(m.configure({ enabled: false })).resolves.toMatchObject({ enabled: false, phase: "off", paneId: null, detail: "" });
    expect(saved()).toEqual(OFF);
    expect([world.interrupted, world.closed]).toEqual([[], []]);
  });

  it("interrupts the gateway, then closes its pane", async () => {
    const { m, world } = await adopted(gateway);
    await m.configure({ enabled: false });
    expect([world.interrupted, world.closed]).toEqual([["local:w1:p1"], ["local:w1:p1"]]);
    expect(saved()).toEqual(OFF);
    expect(m.server()).toBeNull();
    expect(m.isHidden("local", "w1:p1")).toBe(false);
  });

  it("closes the pane of a server that ignores Ctrl+C after 15 s", async () => {
    const { m, world } = await adopted(gateway);
    world.ignoresInterrupt = true;
    const before = world.clock;
    await m.configure({ enabled: false });
    expect(world.clock - before).toBe(15_000);
    expect(world.closed).toEqual(["local:w1:p1"]);
    expect(saved()).toEqual(OFF);
  });

  it("closes a bare shell without Ctrl+C", async () => {
    const { m, world } = await adopted(shell);
    await m.configure({ enabled: false });
    expect([world.interrupted, world.closed]).toEqual([[], ["local:w1:p1"]]);
  });

  it("is refused while herdr does not answer, and writes nothing", async () => {
    const { m, world } = await adopted(gateway);
    const before = readFileSync(statePath, "utf8");
    world.down = true;
    await expect(m.configure({ enabled: false, name: "new" })).rejects.toThrow(new GatewayRefusal(409, "herdr does not answer"));
    expect(readFileSync(statePath, "utf8")).toBe(before);
    expect(m.status()).toMatchObject({ enabled: true, name: "box" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("connection refused"));
  });

  it("is refused while a fresh launch is not in the pane yet", async () => {
    const { m, world } = await launched();
    world.pane = foreign;
    const before = readFileSync(statePath, "utf8");
    await expect(m.configure({ enabled: false })).rejects.toThrow("still starting, try again in a minute");
    expect(readFileSync(statePath, "utf8")).toBe(before);
    expect(world.closed).toEqual([]);
  });
});

describe("configure", () => {
  it("opens one workspace for two quick on calls", async () => {
    const { world, make } = fake();
    const m = make();
    await Promise.all([m.configure({ enabled: true, env: "local" }), m.configure({ enabled: true })]);
    expect([world.created, world.typed.length]).toEqual([1, 1]);
    expect(m.status()).toMatchObject({ enabled: true, env: "local", phase: "starting" });
  });

  it("leaves nothing behind after concurrent on and off", async () => {
    const { world, make } = fake();
    const m = make();
    await Promise.all([m.configure({ enabled: true, env: "local" }), m.configure({ enabled: false })]);
    expect([world.created, world.closed]).toEqual([1, ["local:w2:p1"]]);
    expect(saved()).toEqual({ enabled: false, env: "local", name: "host-name", paneId: null });
    expect(m.status().phase).toBe("off");
  });

  it("refuses to turn on without an environment", async () => {
    const m = fake().make();
    await expect(m.configure({ enabled: true })).rejects.toMatchObject({ code: 400 });
    expect(m.status().enabled).toBe(false);
  });

  it.each(["far", "nowhere"])("refuses the environment %s", async (env) => {
    const m = fake().make();
    await expect(m.configure({ env })).rejects.toMatchObject({ code: 400 });
    expect(m.status()).toMatchObject({ env: null, envs: [{ id: "local", label: "local" }, { id: "other", label: "other" }] });
  });

  it("refuses an environment change while on and saves nothing", async () => {
    const { m } = await adopted(gateway);
    const before = readFileSync(statePath, "utf8");
    await expect(m.configure({ env: "other", name: "new" })).rejects.toMatchObject({ code: 409 });
    expect(readFileSync(statePath, "utf8")).toBe(before);
  });

  it("saves an environment change while off and starts nothing", async () => {
    const { world, make } = fake();
    const m = make();
    await m.configure({ env: "other" });
    await m.tick();
    expect(saved()).toEqual({ enabled: false, env: "other", name: "host-name", paneId: null });
    expect([world.created, world.typed]).toEqual([0, []]);
  });

  it("reports a stored environment that left the config, and off forgets the pane", async () => {
    store({ env: "nowhere" });
    const { world, make } = fake();
    const m = make();
    await m.init();
    expect(m.status().phase).toBe("not_working");
    expect(m.status().detail).toContain("nowhere");
    await m.configure({ enabled: false });
    expect(saved()).toEqual({ enabled: false, env: "nowhere", name: "box", paneId: null });
    expect([world.interrupted, world.closed]).toEqual([[], []]);
  });

  it("rewrites the folder on a name change and types nothing", async () => {
    const { m, world } = await adopted(gateway);
    await m.configure({ name: "new" });
    expect(world.folders).toEqual(["box", "new"]);
    expect(world.typed).toEqual([]);
    expect(saved()).toMatchObject({ name: "new", paneId: "w1:p1" });
  });
});

describe("state file", () => {
  it("is off without a file, named after the host without .local", () => {
    expect(fake().make().status()).toMatchObject({ enabled: false, env: null, name: "host-name", phase: "off" });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["{", "{\"enabled\":true}"])("is off with one warning for %s", async (text) => {
    writeFileSync(statePath, text);
    const m = fake().make();
    await m.init();
    await m.tick();
    expect(m.status().enabled).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
