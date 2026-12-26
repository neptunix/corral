import type { GatewayStatus } from "@shared/gateway-schema";
import type { JSX } from "react";

import { GatewayConversations } from "./GatewayConversations";
import type { GatewayChange } from "../lib/api";
import { allUnused, FOCUS, PHASE_DOT, PHASE_WORD } from "../lib/gateway-view";
import type { GatewayPending } from "../lib/use-gateway";

// Mirrors NAME_MAX in server/spawn.ts.
const NAME_MAX = 96;

const LABEL = "text-xs text-muted-foreground";
const FIELD = `h-8 w-full min-w-0 rounded-md border border-border bg-background px-2 text-sm text-foreground disabled:opacity-50 ${FOCUS}`;
// The invisible ::before makes the 36 px button a 44 px target.
const PRIMARY = `relative h-9 w-full rounded-md bg-primary text-primary-foreground text-sm font-medium hover:bg-primary/90 disabled:opacity-50 before:content-[''] before:absolute before:inset-x-0 before:-inset-y-1 ${FOCUS}`;

interface Props {
  readonly status: GatewayStatus | null;
  readonly pending: GatewayPending;
  readonly error: string | null;
  readonly onToggle: (change: GatewayChange) => void;
  readonly onEnv: (env: string) => void;
  readonly onName: (name: string) => void;
  readonly onEnd: (sessionId: string) => void;
  readonly onOpenTerminal: (env: string, paneId: string) => void;
  readonly onClose: () => void;
}

function Header({ status, pending, onToggle, onClose }: Pick<Props, "status" | "pending" | "onToggle" | "onClose">): JSX.Element {
  return (
    // The ::before targets reach past the rows; conversation rows are positioned, so they stay on top.
    <div className="px-3 py-2.5 flex flex-col gap-1.5 border-b border-border">
      <div className="flex items-center h-5">
        <span className="text-foreground text-sm font-semibold">Phone gateway</span>
        <button type="button" onClick={onClose} title="Collapse"
                className={`relative ml-auto rounded-sm text-muted-foreground hover:text-foreground text-sm before:content-[''] before:absolute before:-top-2.5 before:-right-3 before:w-11 before:h-11 ${FOCUS}`}>⇥</button>
      </div>
      <div className="flex items-center h-4">
        {status !== null && (
          <span className="flex items-center gap-2 text-xs text-foreground">
            <span aria-hidden className={`w-2 h-2 shrink-0 rounded-full ${PHASE_DOT[status.phase]}`} />
            <span>{PHASE_WORD[status.phase]}</span>
            {status.phase === "running" && (
              <span className="-ml-1 text-muted-foreground">
                {`· ${String(status.conversations.length)} of ${String(status.capacity)}`}
              </span>
            )}
          </span>
        )}
        {status?.enabled === true && (
          <button type="button" disabled={pending !== null} onClick={() => { onToggle({ enabled: false }); }}
                  className={`relative ml-auto rounded-sm text-xs text-primary hover:underline disabled:text-muted-foreground before:content-[''] before:absolute before:-top-0.5 before:right-0 before:w-full before:min-w-11 before:h-11 ${FOCUS}`}>
            {pending === "off" ? "Turning off…" : "Turn off"}
          </button>
        )}
      </div>
    </div>
  );
}

function NameInput({ name, disabled, className, onName }: {
  readonly name: string;
  readonly disabled: boolean;
  readonly className: string;
  readonly onName: (name: string) => void;
}): JSX.Element {
  const commit = (value: string): void => {
    const next = value.trim();
    if (next !== "" && next !== name) onName(next);
  };
  return (
    // keyed so a name saved elsewhere replaces the draft
    <input key={name} className={className} defaultValue={name} disabled={disabled} maxLength={NAME_MAX}
           onBlur={(e) => { commit(e.target.value); }}
           onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
  );
}

function Off({ status, pending, onToggle, onEnv, onName }: Pick<Props, "pending" | "onToggle" | "onEnv" | "onName"> & {
  readonly status: GatewayStatus;
}): JSX.Element {
  const { envs, name } = status;
  const env = envs.find((e) => e.id === status.env) ?? envs[0];
  const disabled = pending !== null;
  return (
    <>
      <p className="text-sm text-foreground">See and start your sessions from the Claude app on your phone.</p>
      {envs.length > 1 ? (
        <label className={`flex flex-col gap-1 ${LABEL}`}>
          Environment
          <select className={FIELD} value={env?.id ?? ""} disabled={disabled} onChange={(e) => { onEnv(e.target.value); }}>
            {envs.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </label>
      ) : (
        <div className={`flex flex-col gap-1 ${LABEL}`}>
          <span>Environment</span>
          <span className="text-sm text-foreground">{env?.label ?? "No local environment"}</span>
        </div>
      )}
      <label className={`flex flex-col gap-1 ${LABEL}`}>
        Name
        <NameInput name={name} disabled={disabled} className={FIELD} onName={onName} />
      </label>
      <button type="button" disabled={disabled} className={`${PRIMARY} mt-1`}
              onClick={() => { onToggle(env === undefined ? { enabled: true } : { enabled: true, env: env.id }); }}>
        {pending === "on" ? "Turning on…" : "Turn on"}
      </button>
    </>
  );
}

function Trouble({ status, onOpenTerminal }: Pick<Props, "onOpenTerminal"> & {
  readonly status: GatewayStatus;
}): JSX.Element | null {
  const { phase, detail, nextAttemptAt, env, paneId } = status;
  const open = env === null || paneId === null ? null : (): void => { onOpenTerminal(env, paneId); };
  const screen = detail !== "" && (
    <pre className="rounded bg-muted px-2 py-1.5 whitespace-pre-wrap wrap-anywhere font-mono text-xs text-muted-foreground">{detail}</pre>
  );
  const next = nextAttemptAt !== null && (
    <p className={LABEL}>{`Next attempt at ${new Date(nextAttemptAt).toLocaleTimeString()}`}</p>
  );
  if (phase === "starting") {
    return (
      <div className="flex flex-col gap-2">
        <p className={LABEL}>Waiting for the server to answer.</p>
        {screen}
        {next}
      </div>
    );
  }
  if (phase === "waiting") {
    return (
      <div className="border-l-2 border-warning pl-3 py-1 flex flex-col gap-3">
        <p className="text-sm text-foreground">
          Claude asks once whether you trust the gateway&apos;s folder. Open the terminal and choose Yes.
        </p>
        {open !== null && <button type="button" className={PRIMARY} onClick={open}>Open terminal</button>}
      </div>
    );
  }
  if (phase !== "not_working") return null;
  return (
    <div className="border-l-2 border-destructive pl-3 pt-1 flex flex-col gap-2">
      {screen}
      {nextAttemptAt === null ? <p className="text-xs text-foreground">Turn it off and on to try again.</p> : next}
      {open !== null && (
        <button type="button" onClick={open}
                className={`-my-2 self-start min-w-11 min-h-11 text-left rounded-sm text-xs text-primary hover:underline ${FOCUS}`}>
          Open terminal
        </button>
      )}
    </div>
  );
}

function Footer({ status, pending, onName }: Pick<Props, "pending" | "onName"> & {
  readonly status: GatewayStatus;
}): JSX.Element {
  const { env, envs, name } = status;
  return (
    <div className="mt-auto border-t border-border pt-3 flex flex-col text-xs">
      <div className="flex gap-2">
        <span className="w-20 shrink-0 text-muted-foreground">Environment</span>
        <span className="min-w-0 text-foreground wrap-anywhere">{envs.find((e) => e.id === env)?.label ?? env}</span>
      </div>
      <div className="group">
        <label className="flex items-center gap-2 min-h-11">
          <span className="w-20 shrink-0 text-muted-foreground">Name</span>
          <NameInput name={name} disabled={pending !== null} onName={onName}
                     className={`-ml-2 h-7 flex-1 min-w-0 rounded-md border border-transparent bg-transparent px-[7px] text-xs text-foreground hover:border-border focus:border-border disabled:opacity-50 ${FOCUS}`} />
        </label>
        <p className="pl-[88px] text-muted-foreground hidden group-focus-within:block">
          Starts the title of new conversations.
        </p>
      </div>
      <p className="mt-2 text-muted-foreground">Keep this computer awake: the phone cannot reach it asleep.</p>
    </div>
  );
}

export function GatewayPanel({
  status, pending, error, onToggle, onEnv, onName, onEnd, onOpenTerminal, onClose,
}: Props): JSX.Element {
  return (
    <aside id="gateway-panel" className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <Header status={status} pending={pending} onToggle={onToggle} onClose={onClose} />
      {error !== null && (
        <p role="alert" className="px-3 py-2 border-b border-border text-xs text-destructive wrap-anywhere">{error}</p>
      )}
      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3">
        {status === null && error === null && <p className={LABEL}>Loading…</p>}
        {status?.enabled === false && (
          <Off status={status} pending={pending} onToggle={onToggle} onEnv={onEnv} onName={onName} />
        )}
        {status?.enabled === true && (
          <>
            <Trouble status={status} onOpenTerminal={onOpenTerminal} />
            {status.conversations.length > 0 && (
              <GatewayConversations conversations={status.conversations} disabled={pending !== null} onEnd={onEnd} />
            )}
            {status.phase === "running" && allUnused(status.conversations) && (
              <p className={LABEL}>On your phone: Claude app → Code → Devices → gateway.</p>
            )}
            <Footer status={status} pending={pending} onName={onName} />
          </>
        )}
      </div>
    </aside>
  );
}
