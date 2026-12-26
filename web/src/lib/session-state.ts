import type { SessionStateFields, SessionStateTone } from "@shared/session-state";

export { isLiveLink, sessionStateTone } from "@shared/session-state";
export type { SessionStateFields, SessionStateTone } from "@shared/session-state";

/**
 * What a session row says. Claude's own state wins over herdr's `agent_status` when corral has it, and
 * a state corral could NOT read is rendered distinctly from an idle one — showing "idle" for a session
 * whose registry is unreadable is the exact failure the registryStatus enum exists to prevent.
 *
 * ONE function decides this wording everywhere (card, Unassigned list, modal), so two surfaces can
 * never disagree about what the same session is doing.
 */
export function sessionStateLabel(s: SessionStateFields | null): string {
  if (s === null) return "unknown";
  // Not consulted at all: the first sweep has not landed for this pane. Herdr's status is the honest
  // answer; "state unavailable" would be a permanent false alarm.
  if (s.registryStatus === null) return s.status;
  // NOT "state unavailable". `no-config-dirs` means corral was never TOLD where to look — it is a
  // configuration statement about the environment, not a failure to read this session, and it is the
  // DEFAULT for every remote environment (`claudeConfigDirs` defaults to `[]`). Left in the degraded
  // branch it would replace the herdr status corral genuinely knows with "state unavailable" on every
  // remote session's row, permanently, on a completely healthy fleet. The configuration gap is
  // reported once per environment in the startup report instead, which is the right surface for a
  // thing the operator fixes in a config file.
  if (s.registryStatus === "no-config-dirs") return s.status;
  if (s.registryStatus === "no-session-ref") return "starting";
  if (s.registryStatus !== "ok") return "state unavailable";
  if (s.claudeStatus === null) return s.status;
  if (s.claudeStatus === "waiting" && s.waitingFor !== null && s.waitingFor !== "") {
    return `waiting · ${s.waitingFor}`;
  }
  return s.claudeStatus;
}

// Keyed by tone, NOT by herdr's agent_status — the dot and the label must come from one decision.
// `unknown` keeps the class the herdr-keyed lookup fell back to, so the closing/resuming transients are
// not repainted; the values are pinned in test/ui-safety.test.ts. It lives beside the tone rather than
// in one component because more than one surface paints these dots, and two palettes would drift.
export const TONE_DOT: Record<SessionStateTone, string> = {
  working: "bg-emerald-400 light:bg-emerald-600",
  attention: "bg-red-400 light:bg-red-600",
  idle: "bg-slate-500",
  done: "bg-sky-400 light:bg-sky-600",
  unavailable: "bg-amber-400 light:bg-amber-600",
  unknown: "bg-slate-500",
};

/**
 * Text colours for the same tones — a SIBLING of TONE_DOT, which paints backgrounds. Every surface
 * that puts a tone into TEXT rather than a dot reads this one map: the Unassigned list's bullet and
 * the column marker's number. It lives here for the same reason TONE_DOT does — a second copy in a
 * component is how the two drifted apart before.
 */
export const TONE_TEXT: Record<SessionStateTone, string> = {
  working: "text-emerald-400 light:text-emerald-600",
  attention: "text-red-400 light:text-red-600",
  idle: "text-slate-500",
  done: "text-sky-400 light:text-sky-600",
  unavailable: "text-amber-400 light:text-amber-600",
  unknown: "text-slate-400 light:text-slate-500",
};

// Severity, NOT the union's declaration order — a surface that summarises several sessions in one
// mark has to pick which of them it speaks for. `unavailable` outranks `working` deliberately: it
// means corral could not read that session, and ranking it under a calm tone hides it behind one,
// which is the failure this tone was introduced to prevent.
const TONE_SEVERITY: Record<SessionStateTone, number> = {
  attention: 5, unavailable: 4, working: 3, done: 2, idle: 1, unknown: 0,
};

/**
 * The tone that speaks for a GROUP of sessions — the most urgent one present. An empty group has
 * nothing to speak for and gets the tone that claims nothing.
 */
export function worstTone(tones: readonly SessionStateTone[]): SessionStateTone {
  let worst: SessionStateTone = "unknown";
  for (const t of tones) if (TONE_SEVERITY[t] > TONE_SEVERITY[worst]) worst = t;
  return worst;
}

/**
 * Which SESSION a link points at. A spawn/attach race can persist two links resolving to one live
 * session, so every surface that counts or lists links collapses them on this key first — and they
 * must all collapse the same way, or the card shows one session while the column marker above it
 * says two, with a collapsed column offering nothing to reconcile that against.
 *
 * `sessionId` is part of the key, not the whole of it: after a herdr restart two links can share a
 * paneId (one live at the reused pane, one detached still aimed at it) and only their sessionIds
 * differ.
 */
export function sessionLinkKey(s: { readonly env: string; readonly paneId: string; readonly sessionId: string | null }): string {
  return `${s.env}:${s.paneId}:${s.sessionId ?? ""}`;
}

/** One link per session, the first: a spawn/attach race can persist two. */
export function uniqueLinks<T extends { readonly env: string; readonly paneId: string; readonly sessionId: string | null }>(
  links: readonly T[],
): T[] {
  const seen = new Set<string>();
  return links.filter((s) => {
    const key = sessionLinkKey(s);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
