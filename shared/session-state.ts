import type { RegistryStatus } from "./schema.ts";

// Structural, so an enriched card link and a raw SessionRow both fit.
export interface SessionStateFields {
  readonly status: string;
  readonly claudeStatus: string | null;
  readonly waitingFor: string | null;
  readonly registryStatus: RegistryStatus | null;
}

// `unavailable` (could not read) must not look like `idle`; `unknown` makes no claim.
export type SessionStateTone =
  | "working" | "attention" | "idle" | "done" | "unavailable" | "unknown";

/** herdr's `agent_status` vocabulary; anything else (the closing/resuming synthetics) is no claim. */
function herdrTone(status: string): SessionStateTone {
  if (status === "working") return "working";
  if (status === "blocked") return "attention";
  if (status === "done") return "done";
  if (status === "idle") return "idle";
  return "unknown";
}

// Same branch order as sessionStateLabel, so the dot never contradicts the words beside it.
export function sessionStateTone(s: SessionStateFields | null): SessionStateTone {
  if (s === null) return "unknown";
  if (s.registryStatus === null) return herdrTone(s.status);
  if (s.registryStatus === "no-config-dirs") return herdrTone(s.status);
  // sessionId stays null forever for some panes, so an activity colour here would be permanent.
  if (s.registryStatus === "no-session-ref") return "unknown";
  if (s.registryStatus !== "ok") return "unavailable";
  if (s.claudeStatus === null) return herdrTone(s.status);
  if (s.claudeStatus === "busy") return "working";
  if (s.claudeStatus === "waiting") return "attention";
  if (s.claudeStatus === "idle" || s.claudeStatus === "shell") return "idle";
  // An unknown status may be an active one.
  return "unavailable";
}

export function isWaiting(s: SessionStateFields | null): boolean {
  return sessionStateTone(s) === "attention";
}

/** Structural, like SessionStateFields — a card's session link, seen only through the field below. */
interface MaybeLiveLink {
  readonly live: { readonly detached: boolean } | null;
}

// The ONE liveness rule for card links; a detached link is ended but resumable.
export function isLiveLink<T extends MaybeLiveLink>(s: T): s is T & { live: NonNullable<T["live"]> } {
  return s.live !== null && !s.live.detached;
}
