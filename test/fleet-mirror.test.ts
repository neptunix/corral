import type { EnvState, SessionRow, Snapshot } from "@shared/schema";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFleetMirror, ensureMirrorGitignore, FLEET_MIRROR_FILENAME, mirrorPath, readMirrorFile } from "../server/fleet-mirror.ts";
import type { Poller } from "../server/poller.ts";

const UUID_A = "aaaaaaaa-0000-4000-8000-000000000001";

let tmpDir: string;
beforeEach(() => { tmpDir = mkdtempSync(path.join(os.tmpdir(), "fleet-mirror-test-")); });
afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }); });

function validFile(): unknown {
  return {
    version: 1,
    envs: {
      e1: {
        updatedAt: 1700000000, pendingRestore: false,
        sessions: [{ sessionId: UUID_A, name: "my-tab", cwd: "/repo", workspaceLabel: "acme:web" }],
      },
    },
  };
}

describe("readMirrorFile", () => {
  it("returns null when the file does not exist", () => {
    expect(readMirrorFile(mirrorPath(tmpDir))).toBeNull();
  });

  it("parses a valid mirror file", () => {
    const p = mirrorPath(tmpDir);
    writeFileSync(p, JSON.stringify(validFile()));
    expect(readMirrorFile(p)?.envs.e1?.sessions[0]?.sessionId).toBe(UUID_A);
  });

  it("throws, naming the file, on invalid JSON", () => {
    const p = mirrorPath(tmpDir);
    writeFileSync(p, "{nope");
    expect(() => readMirrorFile(p)).toThrow(p);
  });

  it("rejects a record whose sessionId is not a uuid (fail secure — it must never spawn)", () => {
    const p = mirrorPath(tmpDir);
    const bad = validFile();
    (bad as { envs: { e1: { sessions: { sessionId: string }[] } } }).envs.e1.sessions[0]!.sessionId = "abc; rm -rf /";
    writeFileSync(p, JSON.stringify(bad));
    expect(() => readMirrorFile(p)).toThrow(p);
  });

  it("mirrorPath joins dataDir with the fixed filename", () => {
    expect(mirrorPath("/data")).toBe(path.join("/data", FLEET_MIRROR_FILENAME));
  });
});

const UUID_B = "bbbbbbbb-0000-4000-8000-000000000002";
const UUID_C = "cccccccc-0000-4000-8000-000000000003";

// Same stub as test/reconcile.test.ts — snapshot + subscribers driven by hand.
function fakePoller() {
  let snap: Snapshot = { envs: {}, sessions: [] };
  const subs = new Set<(s: Snapshot) => void>();
  const poller: Poller = {
    getSnapshot: () => snap,
    getAttention: () => ({}), getRegistryUpdatedAt: () => new Map(),
    onSnapshot: (cb) => { subs.add(cb); return () => { subs.delete(cb); }; },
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
  // A real poll hands out a fresh EnvState object for the env it polled; every other emission reuses
  // the previous one. So `set` and `repoll` are polls, and a bare `emit` re-polled nothing.
  const fresh = (envs: Record<string, EnvState>): Record<string, EnvState> =>
    Object.fromEntries(Object.entries(envs).map(([k, v]) => [k, { ...v }]));
  const emit = (): void => { for (const cb of subs) cb(snap); };
  return {
    poller,
    set: (envs: Record<string, EnvState>, sessions: SessionRow[]) => { snap = { envs: fresh(envs), sessions }; },
    emit,
    repoll: () => { snap = { envs: fresh(snap.envs), sessions: snap.sessions }; emit(); },
  };
}

const UP: EnvState = { reachable: true, kind: "local", label: "E1" };
const DOWN: EnvState = { reachable: false, error: "boom", kind: "local", label: "E1" };

function row(env: string, sessionId: string | null, over?: Partial<SessionRow>): SessionRow {
  return {
    env, paneId: `p-${sessionId ?? "x"}`, status: "working", agent: "claude", cwd: "/repo",
    tab: "my-tab", workspace: "acme:web", sessionId, recap: null, recapAt: null, recapStatus: null, recapSource: null,
    statusline: null, statuslineStatus: null, claudeStatus: null, waitingFor: null,
    remoteControl: null, registryStatus: null, claudeName: null, claudeNameUserSet: null, ...over,
  };
}

describe("createFleetMirror write policy", () => {
  it("steady state replaces: a closed session drops, a new one appears", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit(); // first observation: merge (all live) → both recorded, no pending
    fp.set({ e1: UP }, [row("e1", UUID_B), row("e1", UUID_C)]);
    fp.emit(); // steady: C appears at once; A's first miss keeps it
    expect(m.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_A, UUID_B, UUID_C]);
    fp.repoll(); // A's second consecutive miss drops it
    expect(m.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_B, UUID_C]);
    expect(m.getState().envs.e1?.pendingRestore).toBe(false);
  });

  it("one anomalous empty poll does not empty the mirror, and a record seen again resets its miss", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    fp.set({ e1: UP }, []); // e.g. a herdr restart completing between two ticks
    fp.emit();
    expect(m.getState().envs.e1?.sessions).toHaveLength(2);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit(); // both back: misses reset
    fp.set({ e1: UP }, []);
    fp.emit(); // a fresh first miss, not a second
    expect(m.getState().envs.e1?.sessions).toHaveLength(2);
  });

  it("an emission that did not re-poll the env is not a second miss", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    fp.set({ e1: UP }, []); // one bad listing
    fp.emit();
    fp.emit(); // another env's poll, a registry tick, a sweep: e1's listing is the same stale one
    fp.emit();
    expect(m.getState().envs.e1?.sessions).toHaveLength(2);
    fp.repoll(); // a real second poll of e1 that is still empty
    expect(m.getState().envs.e1?.sessions).toHaveLength(0);
  });

  it("BLOCKER CASE: unreachable freezes; reachable-EMPTY after the gap merges (wipes nothing) and sets pendingRestore", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    fp.set({ e1: DOWN }, [row("e1", UUID_A), row("e1", UUID_B)]); // stale rows linger on a failed poll
    fp.emit();
    expect(m.getState().envs.e1?.sessions).toHaveLength(2); // outage: holds
    fp.set({ e1: UP }, []); // herdr restarted empty — reachable with zero sessions
    fp.emit();
    expect(m.getState().envs.e1?.sessions).toHaveLength(2); // NOT wiped
    expect(m.getState().envs.e1?.pendingRestore).toBe(true);
  });

  it("first observation of the process with missing records → merge-only + pendingRestore (corral restarted during the outage)", () => {
    // Seed a mirror file from a "previous corral run", then build a NEW mirror over it.
    const fp1 = fakePoller();
    const m1 = createFleetMirror({ dataDir: tmpDir });
    m1.start(fp1.poller);
    fp1.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp1.emit();
    const fp2 = fakePoller();
    const m2 = createFleetMirror({ dataDir: tmpDir }); // fresh process, no in-memory transition
    m2.start(fp2.poller);
    fp2.set({ e1: UP }, [row("e1", UUID_A)]); // B missing
    fp2.emit();
    expect(m2.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_A, UUID_B]);
    expect(m2.getState().envs.e1?.pendingRestore).toBe(true);
  });

  it("first observation with ALL records live → no pending (fleet intact)", () => {
    const fp1 = fakePoller();
    const m1 = createFleetMirror({ dataDir: tmpDir });
    m1.start(fp1.poller);
    fp1.set({ e1: UP }, [row("e1", UUID_A)]);
    fp1.emit();
    const fp2 = fakePoller();
    const m2 = createFleetMirror({ dataDir: tmpDir });
    m2.start(fp2.poller);
    fp2.set({ e1: UP }, [row("e1", UUID_A)]);
    fp2.emit();
    expect(m2.getState().envs.e1?.pendingRestore).toBe(false);
  });

  it("while pending, polls never drop the pending record; it leaves pending once live again", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    fp.set({ e1: DOWN }, []);
    fp.emit();
    fp.set({ e1: UP }, [row("e1", UUID_A)]); // mid-restore: only A back
    fp.emit();
    for (let i = 0; i < 5; i++) fp.repoll(); // restore may run much later
    expect(m.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_A, UUID_B]);
    expect(m.getState().envs.e1?.pendingIds).toEqual([UUID_B]);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]); // B restored
    fp.emit();
    expect(m.getState().envs.e1?.pendingRestore).toBe(false);
    fp.set({ e1: UP }, [row("e1", UUID_A)]); // B is ordinary now: two misses drop it
    fp.emit();
    fp.repoll();
    expect(m.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_A]);
  });

  it("one of several pending records coming back changes only pendingIds, and is then ordinary", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B), row("e1", UUID_C)]);
    fp.emit();
    fp.set({ e1: DOWN }, []);
    fp.emit();
    fp.set({ e1: UP }, [row("e1", UUID_C)]);
    fp.emit();
    expect(m.getState().envs.e1?.pendingIds).toEqual([UUID_A, UUID_B]);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_C)]); // A restored, same metadata
    fp.emit();
    expect(readMirrorFile(mirrorPath(tmpDir))?.envs.e1?.pendingIds).toEqual([UUID_B]);
    fp.set({ e1: UP }, [row("e1", UUID_C)]); // operator closes A
    fp.emit();
    fp.repoll();
    expect(m.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_B, UUID_C]);
  });

  it("a session closed while ANOTHER record is pending still leaves the mirror (ADR 0008)", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    fp.set({ e1: DOWN }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    fp.set({ e1: UP }, [row("e1", UUID_A)]); // back, B still missing and never returns
    fp.emit();
    fp.set({ e1: UP }, []); // operator closes A, which was live
    fp.emit();
    fp.repoll();
    const env = m.getState().envs.e1;
    expect(env?.sessions.map((s) => s.sessionId)).toEqual([UUID_B]);
    expect(env?.pendingIds).toEqual([UUID_B]);
  });

  it("pendingIds survive a corral restart and are persisted sorted", () => {
    const fp1 = fakePoller();
    const m1 = createFleetMirror({ dataDir: tmpDir });
    m1.start(fp1.poller);
    fp1.set({ e1: UP }, [row("e1", UUID_C), row("e1", UUID_B), row("e1", UUID_A)]);
    fp1.emit();
    fp1.set({ e1: DOWN }, []);
    fp1.emit();
    fp1.set({ e1: UP }, [row("e1", UUID_B)]);
    fp1.emit();
    expect(readMirrorFile(mirrorPath(tmpDir))?.envs.e1?.pendingIds).toEqual([UUID_A, UUID_C]);
    const fp2 = fakePoller();
    const m2 = createFleetMirror({ dataDir: tmpDir });
    m2.start(fp2.poller);
    fp2.set({ e1: UP }, [row("e1", UUID_B)]);
    fp2.emit();
    fp2.repoll();
    expect(m2.getState().envs.e1?.sessions).toHaveLength(3);
    expect(m2.getState().envs.e1?.pendingIds).toEqual([UUID_A, UUID_C]);
  });

  it("loads a legacy mirror file with no pendingIds field and behaves under the new rule", () => {
    const p = mirrorPath(tmpDir);
    writeFileSync(p, JSON.stringify({
      version: 1,
      envs: {
        e1: {
          updatedAt: 1700000000, pendingRestore: true,
          sessions: [
            { sessionId: UUID_A, name: "a", cwd: "/repo", workspaceLabel: "acme:web" },
            { sessionId: UUID_B, name: "b", cwd: "/repo", workspaceLabel: "acme:web" },
          ],
        },
      },
    }));
    expect(() => readMirrorFile(p)).not.toThrow();
    expect(readMirrorFile(p)?.envs.e1?.pendingIds).toEqual([]);

    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    expect(m.getState().envs.e1?.sessions).toHaveLength(2); // loaded intact, not moved aside
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A)]); // first observation of THIS process: merge, pin B missing
    fp.emit();
    expect(m.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_A, UUID_B]);
    expect(m.getState().envs.e1?.pendingRestore).toBe(true);
  });

  it("rows without a valid uuid never enter the mirror", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", null), row("e1", "not-a-uuid"), row("e1", UUID_A)]);
    fp.emit();
    expect(m.getState().envs.e1?.sessions.map((s) => s.sessionId)).toEqual([UUID_A]);
  });

  it("compare-before-write: identical fleet → no second write; updatedAt moves only on structural change", () => {
    const fp = fakePoller();
    let now = 1_000_000_000_000;
    const m = createFleetMirror({ dataDir: tmpDir, nowFn: () => now });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A)]);
    fp.emit();
    const first = readFileSync(mirrorPath(tmpDir), "utf8");
    now += 60_000;
    fp.repoll(); // unchanged fleet, really re-polled
    expect(readFileSync(mirrorPath(tmpDir), "utf8")).toBe(first); // no rewrite, updatedAt untouched
    now += 60_000;
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    const state = m.getState();
    expect(state.envs.e1?.updatedAt).toBe(Math.floor(now / 1000));
  });

  it("a first-miss poll keeps the record without rewriting the file", () => {
    const fp = fakePoller();
    let now = 1_000_000_000_000;
    const m = createFleetMirror({ dataDir: tmpDir, nowFn: () => now });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A), row("e1", UUID_B)]);
    fp.emit();
    const first = readFileSync(mirrorPath(tmpDir), "utf8");
    now += 60_000;
    fp.set({ e1: UP }, [row("e1", UUID_A)]); // B's first miss
    fp.emit();
    expect(readFileSync(mirrorPath(tmpDir), "utf8")).toBe(first);
  });

  it("an env with no claude sessions and no prior entry is not written at all (404 no_mirror stays meaningful)", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, []);
    fp.emit();
    expect(existsSync(mirrorPath(tmpDir))).toBe(false);
    expect(m.getState().envs.e1).toBeUndefined();
  });

  it("an env absent from the snapshot keeps its entry (removed-from-config envs are not pruned)", () => {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP, e2: UP }, [row("e1", UUID_A), row("e2", UUID_B)]);
    fp.emit();
    fp.set({ e1: UP }, [row("e1", UUID_A)]); // e2 gone from config/snapshot
    fp.emit();
    expect(m.getState().envs.e2?.sessions).toHaveLength(1);
  });

  it("a write failure is contained: later subscribers still run, next emissions still work", () => {
    const fp = fakePoller();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const m = createFleetMirror({ dataDir: path.join(tmpDir, "gone") }); // parent dir missing → writeAtomic throws
    m.start(fp.poller);
    const after = vi.fn();
    fp.poller.onSnapshot(after);
    fp.set({ e1: UP }, [row("e1", UUID_A)]);
    expect(() => { fp.emit(); }).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    fp.emit(); // the write is RETRIED (same error) → still one warn: deduped per distinct message
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("[fleet-mirror]"))).toHaveLength(1);
    warn.mockRestore();
  });

  it("a failed write is retried on a later tick even when nothing structural changed since", () => {
    const fp = fakePoller();
    const dir = path.join(tmpDir, "late");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const m = createFleetMirror({ dataDir: dir }); // parent dir missing → the first write fails
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A)]);
    fp.emit(); // write fails (ENOENT)
    expect(existsSync(mirrorPath(dir))).toBe(false);
    mkdirSync(dir, { recursive: true });
    fp.emit(); // identical fleet, zero structural change — persist() still runs and now succeeds
    expect(existsSync(mirrorPath(dir))).toBe(true);
    warn.mockRestore();
  });

  it("corrupt file at startup is renamed aside and mirroring starts fresh", () => {
    writeFileSync(mirrorPath(tmpDir), "{corrupt");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const m = createFleetMirror({ dataDir: tmpDir });
    expect(m.getState().envs).toEqual({});
    const aside = readdirSync(tmpDir).find((f) => f.startsWith(`${FLEET_MIRROR_FILENAME}.corrupt-`));
    expect(aside).toBeDefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

});

describe("createFleetMirror — which name it stores", () => {
  // fleet-restore slugifies this string into the restored session's herdr TAB LABEL, so it is gated
  // exactly like the tab renamer: an auto-derived Claude name must never relabel a tab.
  const nameOf = (m: ReturnType<typeof createFleetMirror>): string | undefined =>
    m.getState().envs.e1?.sessions[0]?.name;

  function mirrorWith(over: Partial<SessionRow>): ReturnType<typeof createFleetMirror> {
    const fp = fakePoller();
    const m = createFleetMirror({ dataDir: tmpDir });
    m.start(fp.poller);
    fp.set({ e1: UP }, [row("e1", UUID_A, over)]);
    fp.emit();
    return m;
  }

  it("stores the session's own name when the operator set it", () => {
    expect(nameOf(mirrorWith({ claudeName: "auth-fix", claudeNameUserSet: true }))).toBe("auth-fix");
  });

  it("falls back to the tab label for a derived name, a null name, and no registry record", () => {
    expect(nameOf(mirrorWith({ claudeName: "Refactoring the poller", claudeNameUserSet: false }))).toBe("my-tab");
    expect(nameOf(mirrorWith({ claudeName: null, claudeNameUserSet: true }))).toBe("my-tab");
    expect(nameOf(mirrorWith({ claudeName: "x", claudeNameUserSet: null }))).toBe("my-tab");
  });

  it("normalizes the stored name, and falls back when it normalizes away", () => {
    expect(nameOf(mirrorWith({ claudeName: "  auth-fix  ", claudeNameUserSet: true }))).toBe("auth-fix");
    expect(nameOf(mirrorWith({ claudeName: "   ", claudeNameUserSet: true }))).toBe("my-tab");
  });
});

describe("ensureMirrorGitignore", () => {
  it("adds the line exactly once, preserving existing content, and untracks a previously tracked mirror", async () => {
    const gi = path.join(tmpDir, ".gitignore");
    writeFileSync(gi, "boards-backup/\n");
    const calls: (readonly string[])[] = [];
    const gitFn = async (_cwd: string, args: readonly string[]): Promise<void> => { calls.push(args); };
    await ensureMirrorGitignore(tmpDir, gitFn);
    await ensureMirrorGitignore(tmpDir, gitFn); // idempotent
    const content = readFileSync(gi, "utf8");
    expect(content.split("\n").filter((l) => l === "fleet-mirror.json*")).toHaveLength(1);
    expect(content.startsWith("boards-backup/\n")).toBe(true);
    expect(calls[0]).toEqual(["rm", "--cached", "--ignore-unmatch", "-q", FLEET_MIRROR_FILENAME]);
  });

  it("creates .gitignore when absent and survives a failing git", async () => {
    const gitFn = async (): Promise<void> => { throw new Error("not a repo"); };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(ensureMirrorGitignore(tmpDir, gitFn)).resolves.toBeUndefined();
    expect(readFileSync(path.join(tmpDir, ".gitignore"), "utf8")).toContain("fleet-mirror.json*");
    warn.mockRestore();
  });
});
