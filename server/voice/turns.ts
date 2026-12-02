import type { SessionRow } from "@shared/schema";

import { recordsEqual } from "../poller.ts";
import { pickLatest, type RegistryRecord } from "../session-registry.ts";

export interface TurnCandidate {
  readonly kind: "finished" | "blocked" | "unblocked";
  readonly sessionId: string;
  readonly paneKey: string;
  readonly waitingFor: string | null;
}
export type TurnState = ReadonlyMap<string, RegistryRecord>;
export interface TurnResult {
  readonly state: TurnState;
  readonly candidates: readonly TurnCandidate[];
  readonly firstSightings: readonly string[];
  readonly paneMoves: readonly { from: string; to: string }[];
}

export function detectTurns(
  prev: TurnState,
  prevPanes: ReadonlyMap<string, string>,
  records: readonly RegistryRecord[],
  rows: readonly SessionRow[],
  envId: string,
): TurnResult & { panes: ReadonlyMap<string, string> } {
  const latest = pickLatest(records);
  const panes = new Map<string, string>();
  const paneKeyOf = new Map<string, string>();
  for (const row of rows) {
    if (row.sessionId === null) continue;
    const key = `${envId}:${row.paneId}`;
    paneKeyOf.set(row.sessionId, key);
    // An untracked id must not advance the mapping, or the later first sighting finds from === to.
    const mapped = latest.has(row.sessionId) ? row.sessionId : prevPanes.get(key);
    if (mapped !== undefined) panes.set(key, mapped);
  }

  const state = new Map<string, RegistryRecord>();
  const candidates: TurnCandidate[] = [];
  const firstSightings: string[] = [];
  for (const [sessionId, paneKey] of paneKeyOf) {
    const next = latest.get(sessionId);
    if (next === undefined) continue;
    state.set(sessionId, next);
    const before = prev.get(sessionId);
    if (before === undefined) {
      firstSightings.push(sessionId);
      continue;
    }
    const emit = (kind: TurnCandidate["kind"]): void => {
      candidates.push({ kind, sessionId, paneKey, waitingFor: next.waitingFor === undefined || next.waitingFor === "" ? null : next.waitingFor });
    };
    const wasWaiting = before.status === "waiting";
    const isWaiting = next.status === "waiting";
    if (isWaiting && !wasWaiting) emit("blocked");
    if (wasWaiting && !isWaiting) emit("unblocked");
    if (next.status === "idle" && !recordsEqual(before, next)) emit("finished");
  }

  const present = new Set(paneKeyOf.keys());
  const paneMoves: { from: string; to: string }[] = [];
  for (const [to, key] of paneKeyOf) {
    const from = prevPanes.get(key);
    // A /clear: same pane, brand-new session, old one gone. Both still present means herdr reshuffled pane ids.
    if (from !== undefined && from !== to && firstSightings.includes(to) && !present.has(from)) paneMoves.push({ from, to });
  }

  return { state, candidates, firstSightings, paneMoves, panes };
}
