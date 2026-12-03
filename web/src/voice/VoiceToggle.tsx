import { useState, type JSX } from "react";

import { useVoice } from "./VoiceContext";
import { api } from "../lib/api";

export function voiceDisabledReason(sessionId: string | null, registryStatus: string | null): string | null {
  if (sessionId === null) return "no Claude session id yet";
  if (registryStatus === "no-config-dirs") return "remote env needs claudeConfigDirs";
  return null;
}

interface Props {
  readonly sessionId: string | null;
  readonly registryStatus: string | null;
  readonly size?: "sm";
}

export function VoiceToggle({ sessionId, registryStatus, size }: Props): JSX.Element {
  const { frame } = useVoice();
  const [error, setError] = useState<string | null>(null);
  const reason = voiceDisabledReason(sessionId, registryStatus);
  const on = sessionId !== null && frame.sessions.includes(sessionId);
  const dimmed = on && !frame.enabled;
  const label = reason !== null ? `Voice unavailable: ${reason}` : dimmed ? "Voice on, master off" : on ? "Voice on" : "Voice off";
  const title = error !== null ? `Voice change failed: ${error}` : reason ?? label;
  const box = size === "sm" ? "w-5 h-5 text-xs" : "w-7 h-7 text-base";

  const click = (): void => {
    if (sessionId === null) return;
    setError(null);
    api.voice.session(sessionId, !on).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  };

  return (
    <button
      type="button"
      aria-pressed={on && reason === null}
      aria-label={label}
      title={title}
      disabled={reason !== null}
      // The row and the card are clickable; this keeps a toggle press from opening the session.
      onPointerDown={(e) => { e.stopPropagation(); }}
      onClick={(e) => { e.stopPropagation(); click(); }}
      className={`shrink-0 flex items-center justify-center rounded ${box} hover:bg-muted disabled:opacity-30 disabled:cursor-not-allowed ${on ? "text-foreground" : "text-muted-foreground"} ${dimmed ? "opacity-50" : ""}`}
    >
      <span aria-hidden>{on ? "🔊" : "🔈"}</span>
    </button>
  );
}
