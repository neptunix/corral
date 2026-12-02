import { SessionRowSchema, type SessionRow } from "@shared/schema";
import { describe, expect, it } from "vitest";

import type { RegistryRecord } from "../server/session-registry.ts";
import { detectTurns, type TurnState } from "../server/voice/turns.ts";

function rec(sessionId: string, fields: Partial<Omit<RegistryRecord, "sessionId">> = {}): RegistryRecord {
  return { sessionId, ...fields };
}
function row(paneId: string, sessionId: string | null): SessionRow {
  return SessionRowSchema.parse({ env: "local", paneId, status: "idle", agent: "claude", cwd: "/repo", tab: "t", workspace: "w", sessionId });
}
function stateOf(...records: RegistryRecord[]): TurnState {
  return new Map(records.map((r) => [r.sessionId, r]));
}

describe("detectTurns", () => {
  it("waiting→idle emits unblocked and finished", () => {
    const prev = stateOf(rec("s1", { status: "waiting", waitingFor: "input needed", updatedAt: 1 }));
    const out = detectTurns(prev, new Map([["local:p1", "s1"]]), [rec("s1", { status: "idle", updatedAt: 2 })], [row("p1", "s1")], "local");
    expect(out.candidates).toEqual([
      { kind: "unblocked", sessionId: "s1", paneKey: "local:p1", waitingFor: null },
      { kind: "finished", sessionId: "s1", paneKey: "local:p1", waitingFor: null },
    ]);
  });

  it("two sessions trading paneIds emit no paneMoves", () => {
    const prev = stateOf(rec("a", { status: "idle" }), rec("b", { status: "idle" }));
    const prevPanes = new Map([["local:p1", "a"], ["local:p2", "b"]]);
    const out = detectTurns(prev, prevPanes, [rec("a", { status: "idle" }), rec("b", { status: "idle" })], [row("p1", "b"), row("p2", "a")], "local");
    expect(out.paneMoves).toEqual([]);
    expect(out.panes.get("local:p1")).toBe("b");
  });

  it("session absent from rows is pruned", () => {
    const prev = stateOf(rec("a", { status: "idle" }), rec("b", { status: "idle" }));
    const out = detectTurns(prev, new Map(), [rec("a", { status: "idle" }), rec("b", { status: "idle" })], [row("p1", "a")], "local");
    expect([...out.state.keys()]).toEqual(["a"]);
  });

  it("first sighting emits nothing", () => {
    const out = detectTurns(new Map(), new Map(), [rec("s1", { status: "waiting", waitingFor: "input needed" })], [row("p1", "s1")], "local");
    expect(out.candidates).toEqual([]);
    expect(out.firstSightings).toEqual(["s1"]);
    expect(out.state.get("s1")?.status).toBe("waiting");
  });

  it("busy→idle emits finished", () => {
    const out = detectTurns(stateOf(rec("s1", { status: "busy" })), new Map(), [rec("s1", { status: "idle" })], [row("p1", "s1")], "local");
    expect(out.candidates).toEqual([{ kind: "finished", sessionId: "s1", paneKey: "local:p1", waitingFor: null }]);
    expect(out.firstSightings).toEqual([]);
  });

  it("idle→idle with changed updatedAt emits finished", () => {
    const out = detectTurns(stateOf(rec("s1", { status: "idle", updatedAt: 1 })), new Map(), [rec("s1", { status: "idle", updatedAt: 2 })], [row("p1", "s1")], "local");
    expect(out.candidates.map((c) => c.kind)).toEqual(["finished"]);
  });

  it("idle→idle unchanged emits nothing", () => {
    const out = detectTurns(stateOf(rec("s1", { status: "idle", updatedAt: 1 })), new Map(), [rec("s1", { status: "idle", updatedAt: 1 })], [row("p1", "s1")], "local");
    expect(out.candidates).toEqual([]);
  });

  it("busy→waiting emits blocked with waitingFor", () => {
    const out = detectTurns(stateOf(rec("s1", { status: "busy" })), new Map(), [rec("s1", { status: "waiting", waitingFor: "input needed" })], [row("p1", "s1")], "local");
    expect(out.candidates).toEqual([{ kind: "blocked", sessionId: "s1", paneKey: "local:p1", waitingFor: "input needed" }]);
  });

  it("waiting→busy emits unblocked", () => {
    const out = detectTurns(stateOf(rec("s1", { status: "waiting", waitingFor: "input needed" })), new Map(), [rec("s1", { status: "busy" })], [row("p1", "s1")], "local");
    expect(out.candidates.map((c) => c.kind)).toEqual(["unblocked"]);
  });

  it("pane changing to a new sessionId whose old id vanished reports paneMove {from,to}", () => {
    const prev = stateOf(rec("old", { status: "idle" }));
    const out = detectTurns(prev, new Map([["local:p1", "old"]]), [rec("new", { status: "idle" })], [row("p1", "new")], "local");
    expect(out.paneMoves).toEqual([{ from: "old", to: "new" }]);
    expect(out.firstSightings).toEqual(["new"]);
    expect([...out.state.keys()]).toEqual(["new"]);
  });

  it("a /clear whose row arrives before its record is reported once the record appears", () => {
    const prev = stateOf(rec("old", { status: "idle" }));
    const first = detectTurns(prev, new Map([["local:p1", "old"]]), [], [row("p1", "new")], "local");
    expect(first.paneMoves).toEqual([]);
    expect(first.firstSightings).toEqual([]);
    const second = detectTurns(first.state, first.panes, [rec("new", { status: "idle" })], [row("p1", "new")], "local");
    expect(second.paneMoves).toEqual([{ from: "old", to: "new" }]);
  });

  it("a new session in a pane while the old id is still on another row emits no paneMove", () => {
    const prev = stateOf(rec("old", { status: "idle" }));
    const out = detectTurns(prev, new Map([["local:p1", "old"]]), [rec("old", { status: "idle" }), rec("new", { status: "idle" })], [row("p1", "new"), row("p2", "old")], "local");
    expect(out.firstSightings).toEqual(["new"]);
    expect(out.paneMoves).toEqual([]);
  });

  it("a row whose sessionId has no record emits no candidate and is not a first sighting", () => {
    const out = detectTurns(new Map(), new Map(), [], [row("p1", "s1")], "local");
    expect(out.candidates).toEqual([]);
    expect(out.firstSightings).toEqual([]);
    expect(out.state.size).toBe(0);
  });
});
