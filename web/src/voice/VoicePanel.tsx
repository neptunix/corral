import { VoiceModeSchema } from "@shared/voice-schema";
import { useState, type JSX } from "react";

import { useVoice } from "./VoiceContext";
import { api } from "../lib/api";

const PROVIDER = { soniox: "Soniox", openrouter: "OpenRouter" } as const;

export function VoicePanel({ onClose }: { readonly onClose: () => void }): JSX.Element {
  const { frame, player } = useVoice();
  const nameOf = (id: string): string => frame.entries.find((e) => e.id === id)?.name ?? id;
  const history = [...frame.entries].sort((a, b) => b.createdAt - a.createdAt);
  const replayBlocked = "Turn voice on for this session to replay";
  const canReplay = (e: { readonly sessionId: string }): boolean => frame.enabled && frame.sessions.includes(e.sessionId);
  const needsUnlock = frame.sessions.length > 0 && !player.unlocked;
  const [error, setError] = useState<string | null>(null);
  const run = (call: Promise<unknown>): void => {
    setError(null);
    call.catch((err: unknown) => { setError(err instanceof Error ? err.message : String(err)); });
  };

  return (
    <aside id="voice-panel" className="shrink-0 w-80 border-l border-border flex flex-col overflow-hidden bg-card">
      <div className="px-3 py-2 border-b border-border flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <span className="text-foreground text-sm font-semibold">Voice</span>
          <span className="text-xs text-muted-foreground">
            voice: {frame.provider === null ? "browser" : PROVIDER[frame.provider]}
          </span>
          <button type="button" onClick={onClose} className="ml-auto text-muted-foreground hover:text-foreground text-sm"
                  title="Collapse">⇥</button>
        </div>
        <label className="flex items-center gap-2 text-xs text-foreground">
          <input type="checkbox" role="switch" checked={frame.enabled} aria-checked={frame.enabled}
                 onChange={() => { run(api.voice.master(!frame.enabled)); }} />
          Voice master switch
        </label>
        <label className="flex items-center gap-2 text-xs text-foreground">
          Voice mode
          <select value={frame.mode} className="bg-card border border-border rounded px-1 py-0.5"
                  onChange={(e) => {
                    const mode = VoiceModeSchema.safeParse(e.target.value);
                    if (mode.success) run(api.voice.mode(mode.data));
                  }}>
            <option value="summary" disabled={!frame.keys.openrouter}>
              {frame.keys.openrouter ? "Summary" : "Summary (needs OPENROUTER_API_KEY — speaking verbatim)"}
            </option>
            <option value="verbatim">Verbatim</option>
          </select>
        </label>
        {error !== null && <p role="alert" className="text-xs text-red-500">{error}</p>}
        {needsUnlock && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            Browsers block sound until you interact.
            <button type="button" onClick={() => { player.unlock(); }} className="text-primary hover:underline">Enable sound</button>
          </div>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
        <section className="flex flex-col gap-1">
          {player.playing === null ? (
            <p className="text-xs text-muted-foreground">Nothing playing</p>
          ) : (
            <div className="flex items-center gap-2 text-xs text-foreground">
              <span>Now playing: {nameOf(player.playing)}</span>
              <button type="button" onClick={() => { player.skip(); }} className="ml-auto text-primary hover:underline">Skip</button>
            </div>
          )}
          {player.queue.length > 0 && (
            <ul aria-label="Queue" className="pl-2 text-xs text-muted-foreground">
              {player.queue.map((id) => <li key={id}>{nameOf(id)}</li>)}
            </ul>
          )}
          <button type="button" onClick={() => { player.stopAll(); }} className="self-start text-xs text-primary hover:underline">
            Stop all
          </button>
        </section>
        <section>
          <h3 className="text-xs uppercase tracking-wide text-muted-foreground">History</h3>
          <ul aria-label="History" className="flex flex-col gap-1 mt-1">
            {history.map((e) => (
              <li key={e.id} className="text-xs flex flex-col">
                <span className="flex items-baseline gap-2">
                  <span className="text-foreground truncate">{e.name}</span>
                  <span className="text-muted-foreground">{e.kind} · {e.state}</span>
                  {e.state === "ready" && (
                    <button type="button" onClick={() => { player.replay(e.id); }}
                            disabled={!canReplay(e)} title={canReplay(e) ? undefined : replayBlocked}
                            className="ml-auto text-primary hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed">Replay</button>
                  )}
                </span>
                {e.note !== null && <span className="text-muted-foreground">{e.note}</span>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </aside>
  );
}
