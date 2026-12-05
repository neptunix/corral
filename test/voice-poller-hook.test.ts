import type { SessionRow } from "@shared/schema";
import { describe, expect, it, vi } from "vitest";

import type { HerdrEnv } from "../environments.ts";
import { createPoller } from "../server/poller.ts";
import type { RegistryRead } from "../server/session-registry.ts";

const A: HerdrEnv = { id: "a", label: "A", kind: "local", claudeConfigDirs: [], spawnCommand: "claude", repos: {} };
const SID = "11111111-1111-4111-8111-111111111111";
const row = (paneId: string, sessionId: string | null): SessionRow => ({
  env: "a", paneId, status: "working", agent: "claude", cwd: "/x", tab: "t", workspace: "w",
  sessionId, recap: null, recapAt: null, recapStatus: null, recapSource: null, statusline: null, statuslineStatus: null,
  claudeStatus: null, waitingFor: null, remoteControl: null, registryStatus: null, claudeName: null, claudeNameUserSet: null,
});
const ok = (records: RegistryRead["records"]): RegistryRead => ({ records, status: "ok", truncated: false });

describe("poller onRegistry hook", () => {
  it("is called with the env, the read and that env's rows", async () => {
    const onRegistry = vi.fn();
    const p = createPoller({ envs: [A], list: () => Promise.resolve([row("p1", SID)]), onRegistry });
    await p.pollOnce();
    const read = ok([{ sessionId: SID, status: "busy" }]);
    p.applyRegistry(A, read);
    expect(onRegistry).toHaveBeenCalledTimes(1);
    const [env, gotRead, rows] = onRegistry.mock.calls[0] ?? [];
    expect(env).toBe(A);
    expect(gotRead).toBe(read);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ paneId: "p1", sessionId: SID });
  });

  it("a throwing hook is logged and does not stop the broadcast", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const onRegistry = vi.fn(() => { throw new Error("boom"); });
    const p = createPoller({ envs: [A], list: () => Promise.resolve([row("p1", SID)]), onRegistry });
    await p.pollOnce();
    const seen: string[] = [];
    p.onSnapshot((s) => { seen.push(s.sessions[0]?.claudeStatus ?? "none"); });
    expect(() => { p.applyRegistry(A, ok([{ sessionId: SID, status: "waiting" }])); }).not.toThrow();
    expect(seen.at(-1)).toBe("waiting");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
    warn.mockRestore();
  });
});
