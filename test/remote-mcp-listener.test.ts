import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import { startEnvListener } from "../server/remote-mcp/listener.ts";
import type { PinnedDeps } from "../server/remote-mcp/pinned-client.ts";

// test/setup.ts points CORRAL_HOME at a temp dir, so these never touch a real corral home.
const env: Extract<HerdrEnv, { kind: "remote" }> = {
  id: "envA", label: "Env A", kind: "remote", sshHost: "host1", socket: "/s.sock", herdrBin: "/herdr",
  mcpSocket: "/home/u/.corral/mcp.sock", claudeConfigDirs: [], spawnCommand: "claude", repos: {},
};

const poller = {
  getSnapshot: () => ({ sessions: [], envs: {}, at: 0 }),
  refreshEnv: () => Promise.resolve(),
};

const deps: PinnedDeps = {
  env, envs: [env], poller, storage: undefined,
  paneLookup: () => Promise.resolve(null),
};

const INIT = {
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
};

function collect(sock: net.Socket, want: (msg: unknown) => boolean, timeoutMs = 4000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => { reject(new Error("timed out waiting for a reply")); }, timeoutMs);
    sock.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.trim() !== "") {
          const msg: unknown = JSON.parse(line);
          if (want(msg)) {
            clearTimeout(timer);
            resolve(msg);
            return;
          }
        }
        nl = buf.indexOf("\n");
      }
    });
    sock.on("close", () => { clearTimeout(timer); reject(new Error("socket closed before a reply")); });
  });
}

function hasResultId(msg: unknown, id: number): boolean {
  return typeof msg === "object" && msg !== null && "id" in msg && msg.id === id && "result" in msg;
}

const started: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const l of started.splice(0)) await l.close();
});

describe("remote MCP listener", () => {
  it("handshakes when the preamble and the first request arrive in ONE chunk", async () => {
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    started.push(listener);
    const sock = net.createConnection(listener.socketPath);
    await new Promise<void>((r) => sock.once("connect", () => { r(); }));

    // A reader that consumes past the newline swallows `initialize` and the handshake hangs silently.
    sock.write(`${JSON.stringify({ v: 1, paneId: "w1:p1", cwd: "/repo" })}\n${JSON.stringify(INIT)}\n`);

    const reply = await collect(sock, (m) => hasResultId(m, 1));
    expect(reply).toBeDefined();
    sock.destroy();
  });

  it("handshakes when the preamble line is split mid-JSON across chunks", async () => {
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    started.push(listener);
    const sock = net.createConnection(listener.socketPath);
    await new Promise<void>((r) => sock.once("connect", () => { r(); }));

    const preamble = JSON.stringify({ v: 1, paneId: "w1:p1", cwd: "/repo" });
    sock.write(preamble.slice(0, 10));
    await new Promise((r) => setTimeout(r, 20));
    sock.write(`${preamble.slice(10)}\n`);
    await new Promise((r) => setTimeout(r, 20));
    sock.write(`${JSON.stringify(INIT)}\n`);

    const reply = await collect(sock, (m) => hasResultId(m, 1));
    expect(reply).toBeDefined();
    sock.destroy();
  });

  it("offers the reduced tool set — no corral_fleet", async () => {
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    started.push(listener);
    const sock = net.createConnection(listener.socketPath);
    await new Promise<void>((r) => sock.once("connect", () => { r(); }));
    sock.write(`${JSON.stringify({ v: 1, paneId: "w1:p1", cwd: "/repo" })}\n${JSON.stringify(INIT)}\n`);
    await collect(sock, (m) => hasResultId(m, 1));
    sock.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);

    const reply = await collect(sock, (m) => hasResultId(m, 2));
    const names = JSON.stringify(reply);
    expect(names).toContain("corral_whoami");
    expect(names).toContain("corral_spawn");
    expect(names).not.toContain("corral_fleet");
    sock.destroy();
  });

  it("drops a connection whose preamble is not valid", async () => {
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    started.push(listener);
    const sock = net.createConnection(listener.socketPath);
    await new Promise<void>((r) => sock.once("connect", () => { r(); }));
    sock.write("not json at all\n");
    await new Promise<void>((r) => sock.once("close", () => { r(); }));
    expect(sock.destroyed).toBe(true);
  });

  it("drops a connection that floods the preamble with no newline", async () => {
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    started.push(listener);
    const sock = net.createConnection(listener.socketPath);
    // The listener destroys the peer mid-write, so the client's own write fails with EPIPE.
    sock.on("error", () => undefined);
    await new Promise<void>((r) => sock.once("connect", () => { r(); }));
    sock.write("x".repeat(9000));
    await new Promise<void>((r) => sock.once("close", () => { r(); }));
    expect(sock.destroyed).toBe(true);
  });

  it("stays quiet when a peer connects and hangs up without speaking", async () => {
    // corral's own tunnel probe does this every tick; treating it as a fault would flood the log.
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    started.push(listener);
    const sock = net.createConnection(listener.socketPath);
    await new Promise<void>((r) => sock.once("connect", () => { r(); }));
    sock.destroy();
    await new Promise<void>((r) => sock.once("close", () => { r(); }));
    expect(sock.destroyed).toBe(true);
  });

  it("closes established sessions when the listener closes, instead of waiting for them", async () => {
    // Long-lived by design, so a close that only stops accepting would hang the shutdown.
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    const sock = net.createConnection(listener.socketPath);
    await new Promise<void>((r) => sock.once("connect", () => { r(); }));
    sock.write(`${JSON.stringify({ v: 1, paneId: "w1:p1", cwd: "/repo" })}\n${JSON.stringify(INIT)}\n`);
    await collect(sock, (m) => hasResultId(m, 1));

    const closed = new Promise<void>((r) => sock.once("close", () => { r(); }));
    await listener.close();
    await closed;
    expect(sock.destroyed).toBe(true);
  });

  it("releases the connection when the peer goes away, and keeps serving the next one", async () => {
    const listener = await startEnvListener(deps, "http://127.0.0.1:1");
    started.push(listener);
    for (const _ of [0, 1]) {
      const sock = net.createConnection(listener.socketPath);
      await new Promise<void>((r) => sock.once("connect", () => { r(); }));
      sock.write(`${JSON.stringify({ v: 1, paneId: "w1:p1", cwd: "/repo" })}\n${JSON.stringify(INIT)}\n`);
      await collect(sock, (m) => hasResultId(m, 1));
      sock.end();
      await new Promise<void>((r) => sock.once("close", () => { r(); }));
    }
    expect(true).toBe(true);
  });
});
