import type { GatewayConversation, GatewayPhase, GatewayStatus } from "@shared/gateway-schema";
import { useState, type JSX } from "react";

import type { GatewayChange } from "../lib/api";

// Mirrors NAME_MAX in server/spawn.ts.
const NAME_MAX = 96;

const PHASE_WORD: Record<GatewayPhase, string> = {
  off: "Off", starting: "Starting", waiting: "Waiting for you", running: "Running", not_working: "Not working",
};

const BUTTON = "min-h-11 px-3 rounded-md border border-border text-sm text-foreground disabled:opacity-50";
const FIELD = "min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm text-foreground disabled:opacity-50";

interface Props {
  readonly status: GatewayStatus | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onToggle: (change: GatewayChange) => void;
  readonly onEnv: (env: string) => void;
  readonly onName: (name: string) => void;
  readonly onEnd: (sessionId: string) => void;
  readonly onOpenTerminal: (env: string, paneId: string) => void;
  readonly onClose: () => void;
}

function Conversation({ conversation, pending, onEnd }: {
  readonly conversation: GatewayConversation;
  readonly pending: boolean;
  readonly onEnd: (sessionId: string) => void;
}): JSX.Element {
  const [asking, setAsking] = useState(false);
  const { sessionId, title, busy, url } = conversation;
  return (
    <li className="border border-border rounded-md p-2 flex flex-col gap-1">
      <span className="text-sm text-foreground break-words">{title}</span>
      <span className="text-xs text-muted-foreground">{busy ? "busy" : "idle"}</span>
      {asking && <p className="text-xs text-foreground">The conversation will stop and move to the archive.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {url !== null && (
          <a className="inline-flex items-center min-h-11 text-sm text-primary underline" href={url}
             target="_blank" rel="noopener noreferrer">Open in Claude</a>
        )}
        <button type="button" disabled={pending} className={`${BUTTON} ml-auto`}
                onClick={() => {
                  if (asking) onEnd(sessionId);
                  setAsking(!asking);
                }}>
          End and archive
        </button>
        {asking && <button type="button" className={BUTTON} onClick={() => { setAsking(false); }}>Cancel</button>}
      </div>
    </li>
  );
}

function Phase({ status, onOpenTerminal }: {
  readonly status: GatewayStatus;
  readonly onOpenTerminal: (env: string, paneId: string) => void;
}): JSX.Element {
  const { phase, detail, nextAttemptAt, env, paneId, conversations, capacity } = status;
  const troubled = phase === "starting" || phase === "not_working";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <span className="text-sm font-semibold text-foreground">{PHASE_WORD[phase]}</span>
        {phase === "running" && (
          <span className="text-xs text-muted-foreground">{`${String(conversations.length)} of ${String(capacity)}`}</span>
        )}
      </div>
      {(phase === "waiting" || phase === "not_working") && env !== null && paneId !== null && (
        <button type="button" className={BUTTON} onClick={() => { onOpenTerminal(env, paneId); }}>Open terminal</button>
      )}
      {troubled && detail !== "" && (
        <pre className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">{detail}</pre>
      )}
      {troubled && nextAttemptAt !== null && (
        <p className="text-xs text-muted-foreground">{`Next attempt at ${new Date(nextAttemptAt).toLocaleTimeString()}.`}</p>
      )}
      {phase === "not_working" && nextAttemptAt === null && (
        <p className="text-xs text-foreground">To try again, turn it off and on.</p>
      )}
    </div>
  );
}

function Settings({ status, pending, onToggle, onEnv, onName }: {
  readonly status: GatewayStatus;
  readonly pending: boolean;
  readonly onToggle: (change: GatewayChange) => void;
  readonly onEnv: (env: string) => void;
  readonly onName: (name: string) => void;
}): JSX.Element {
  const { enabled, envs, name } = status;
  const env = (envs.find((e) => e.id === status.env) ?? envs[0])?.id;
  const commit = (value: string): void => {
    const next = value.trim();
    if (next !== "" && next !== name) onName(next);
  };
  return (
    <div className="flex flex-col gap-2">
      <button type="button" role="switch" aria-checked={enabled} aria-label="Phone gateway" disabled={pending}
              className={`${BUTTON} aria-checked:bg-primary aria-checked:text-primary-foreground`}
              onClick={() => {
                onToggle(enabled || env === undefined ? { enabled: !enabled } : { enabled: true, env });
              }}>
        {enabled ? "On" : "Off — turn on"}
      </button>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Environment
        <select className={FIELD} value={env ?? ""} disabled={enabled || pending}
                onChange={(e) => { onEnv(e.target.value); }}>
          {envs.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Name
        {/* keyed so a name saved elsewhere replaces the draft */}
        <input key={name} className={FIELD} defaultValue={name} disabled={pending} maxLength={NAME_MAX}
               onBlur={(e) => { commit(e.target.value); }}
               onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      </label>
    </div>
  );
}

export function GatewayPanel({
  status, pending, error, onToggle, onEnv, onName, onEnd, onOpenTerminal, onClose,
}: Props): JSX.Element {
  return (
    <aside id="gateway-panel" className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <div className="flex items-center gap-2 px-3 border-b border-border">
        <span className="text-foreground text-sm font-semibold">Phone gateway</span>
        <button type="button" onClick={onClose} title="Collapse"
                className="ml-auto min-w-11 min-h-11 text-muted-foreground hover:text-foreground text-sm">⇥</button>
      </div>
      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3 break-words">
        {error !== null && <p role="alert" className="text-xs text-red-500">{error}</p>}
        {status === null ? (
          error === null && <p className="text-xs text-muted-foreground">Loading…</p>
        ) : (
          <>
            <Phase status={status} onOpenTerminal={onOpenTerminal} />
            {status.conversations.length > 0 && (
              <ul className="flex flex-col gap-2">
                {status.conversations.map((c) => (
                  <Conversation key={c.sessionId} conversation={c} pending={pending} onEnd={onEnd} />
                ))}
              </ul>
            )}
            <Settings status={status} pending={pending} onToggle={onToggle} onEnv={onEnv} onName={onName} />
          </>
        )}
        <p className="text-xs text-muted-foreground">The phone cannot reach a sleeping computer.</p>
      </div>
    </aside>
  );
}
