import { BoardSchema, DEFAULT_COLUMNS } from "@shared/board-schema.ts";
import type { Board } from "@shared/board-schema.ts";
import { SessionRowSchema } from "@shared/schema.ts";
import type { AttentionMap, EnvState, SessionRow } from "@shared/schema.ts";
import { describe, expect, it } from "vitest";

import { buildLiveIndex } from "../server/live-resolve.ts";
import { buildRecent, RECENT_LIMIT } from "../server/recent.ts";

const row = (paneId: string, over: Partial<SessionRow> = {}): SessionRow => SessionRowSchema.parse({
  env: "alpha", paneId, status: "idle", agent: "claude", cwd: "/repo/path", tab: "t", workspace: "w",
  sessionId: `sid-${paneId}`, ...over,
});

const link = (paneId: string, sessionId: string | null = `sid-${paneId}`) => ({
  env: "alpha", paneId, sessionId, tabId: "tab", tabLabel: "t", workspaceId: "w1",
  workspaceLabel: "w", name: paneId, cwdSnapshot: "/repo/path",
});

interface TaskInput {
  id: string;
  updatedAt?: number;
  sessions?: ReturnType<typeof link>[];
  logAtMs?: number;
}

const board = (id: string, tasks: TaskInput[]): Board => BoardSchema.parse({
  id, label: id.toUpperCase(), columns: DEFAULT_COLUMNS,
  tasks: tasks.map((t) => ({
    id: t.id, title: t.id, status: "todo", createdAt: 0, updatedAt: t.updatedAt ?? 0,
    sessions: t.sessions ?? [],
    log: t.logAtMs === undefined ? [] : [0, t.logAtMs].map((atMs) => ({ atMs, source: "corral", kind: "note", text: "n" })),
  })),
});

const run = (a: {
  boards: Board[]; rows?: SessionRow[]; attention?: AttentionMap;
  registryAt?: [string, number][]; envs?: Record<string, EnvState>;
}) => buildRecent({
  boards: a.boards,
  index: buildLiveIndex(a.rows ?? []),
  attention: a.attention ?? {},
  registryAt: new Map(a.registryAt ?? []),
  envs: a.envs ?? { alpha: { reachable: true } },
});

const ids = (r: ReturnType<typeof run>): string[] => r.cards.map((c) => c.task.id);

describe("buildRecent", () => {
  it("orders by the latest of registry, attention, log and card time", () => {
    const r = run({
      boards: [board("one", [
        { id: "log", sessions: [link("p0")], logAtMs: 99_000 },
        { id: "card", sessions: [link("p1")], updatedAt: 100 },
        { id: "registry", sessions: [link("p2")] },
        { id: "attention", sessions: [link("p3")] },
      ])],
      rows: [row("p2"), row("p3")],
      registryAt: [["alpha:p2", 101_000]],
      attention: { "alpha:p3": { state: "finished", since: 102_000, sessionName: null, lastLines: "", captured: false } },
    });
    expect(r.cards.map((c) => [c.task.id, c.activityAtMs])).toEqual([
      ["attention", 102_000], ["registry", 101_000], ["card", 100_000], ["log", 99_000],
    ]);
  });

  it("a working session in a reachable env counts as now", () => {
    const r = run({
      boards: [board("one", [
        { id: "idle", sessions: [link("p0")], logAtMs: 900_000 },
        { id: "w-c", sessions: [link("p1")], logAtMs: 1 },
        { id: "w-b", sessions: [link("p2")], logAtMs: 1 },
        { id: "w-a", sessions: [link("p3")], logAtMs: 2 },
      ])],
      rows: [row("p1", { status: "working" }), row("p2", { status: "working" }), row("p3", { status: "working" })],
    });
    expect(ids(r)).toEqual(["w-a", "w-b", "w-c", "idle"]);
  });

  it("a working row of an unreachable env does not count as now", () => {
    const r = run({
      boards: [board("one", [
        { id: "idle", sessions: [link("p0")], logAtMs: 900_000 },
        { id: "stale", sessions: [link("p1")], logAtMs: 1 },
      ])],
      rows: [row("p1", { status: "working" })],
      envs: { alpha: { reachable: false } },
    });
    expect(ids(r)).toEqual(["idle", "stale"]);
  });

  it("keeps a waiting card older than the 30th", () => {
    const recent = Array.from({ length: RECENT_LIMIT + 1 }, (_, i) => ({
      id: `r${String(i)}`, sessions: [link(`p${String(i)}`)], logAtMs: 1000 + i,
    }));
    const r = run({
      boards: [board("one", [...recent, { id: "waiting", sessions: [link("px")], logAtMs: 1 }])],
      rows: [row("px", { status: "blocked" })],
    });
    expect([r.cards.length, r.cards.at(-1)?.task.id]).toEqual([RECENT_LIMIT + 1, "waiting"]);
  });

  it("drops cards without a session link", () => {
    const r = run({ boards: [board("one", [{ id: "bare", logAtMs: 5 }, { id: "linked", sessions: [link("p0")] }])] });
    expect(ids(r)).toEqual(["linked"]);
  });

  it("waitingByBoard counts live sessions once, also outside the limit", () => {
    const recent = Array.from({ length: RECENT_LIMIT }, (_, i) => ({
      id: `r${String(i)}`, sessions: [link(`n${String(i)}`)], logAtMs: 1000 + i,
    }));
    const r = run({
      boards: [
        board("one", [
          ...recent,
          { id: "a", sessions: [link("p1"), link("p1")] },
          { id: "b", sessions: [link("stale", "sid-p1"), link("p2", "sid-gone"), link("p3")] },
        ]),
        board("two", [{ id: "c", sessions: [link("p2", "sid-gone")] }]),
      ],
      rows: [
        row("p1", { status: "blocked" }),
        row("p2", { status: "blocked" }),
        row("p3", { status: "blocked", registryStatus: "read-error" }),
      ],
    });
    expect(r.waitingByBoard).toEqual({ one: 1, two: 0 });
  });

  it("cards carry no log", () => {
    const r = run({ boards: [board("one", [{ id: "a", sessions: [link("p0")], logAtMs: 5 }])] });
    expect(r.cards[0]?.task).not.toHaveProperty("log");
  });
});
