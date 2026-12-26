import type { BoardFrame, SpawnPreset } from "@shared/board-schema";
import type { DiagnosticsSnapshot } from "@shared/diagnostics-schema";
import { computeRollup, emptyDiagnostics } from "@shared/diagnostics-schema";
import type { AttentionMap, EnvState } from "@shared/schema";
import { useEffect, useRef, useState, type JSX } from "react";

import { AttentionFeed } from "./AttentionFeed";
import { AttentionBadges } from "./AttentionMarks";
import { GatewayPanel } from "./GatewayPanel";
import { HealthPanel } from "./HealthPanel";
import { PhoneIcon } from "./icons/phoneIcon";
import { boardAttention, countStates } from "../lib/attention";
import { badgeCount, buildFixPreset, pickSnapshot, renderedChecks } from "../lib/diagnostics-view";
import { envLabel } from "../lib/env";
import { PHASE_DOT, PHASE_WORD } from "../lib/gateway-view";
import { useGateway } from "../lib/use-gateway";

type Open = "none" | "attention" | "health" | "gateway";

interface Props {
  /** `null` means no carrier — no frame and no seed, as on a board switch. Not "nothing is wrong". */
  readonly diagnostics: DiagnosticsSnapshot | null;
  readonly streamDown: boolean;
  readonly attention: AttentionMap;
  readonly boards: readonly BoardFrame[];
  readonly envs: Readonly<Record<string, EnvState>>;
  readonly activeBoardId: string | null;
  readonly showUnassigned: boolean;
  readonly onOpen: (env: string, paneId: string) => void;
  // Spawns a fixer session for the active board's task list — undefined would need no board to
  // attach an ad-hoc task to. Fires only when the panel offers "Fix issues" (boardScoped and there
  // is something fixable), same gating as the button itself.
  readonly onFixIssues: (built: { readonly title: string; readonly description: string; readonly preset: SpawnPreset }) => void;
}

function healthPhrase(count: number, info: number): string {
  if (count === 1) return "1 problem";
  if (count > 1) return `${String(count)} problems`;
  if (info === 1) return "1 recommendation";
  if (info > 1) return `${String(info)} recommendations`;
  return "OK";
}

/**
 * Owns the right-hand side: the icon strip, WHICH panel is open, and the one snapshot slot.
 *
 * One `open` variable rather than a flag per panel — two flags would allow both panels at once and
 * there is room for one. One snapshot slot rather than a streamed value plus a Recheck override —
 * the digit and the rows it summarizes must be the same value by construction.
 */
export function SideRail({
  diagnostics, streamDown, attention, boards, envs, activeBoardId, showUnassigned, onOpen, onFixIssues,
}: Props): JSX.Element {
  const [open, setOpen] = useState<Open>("none");
  const [held, setHeld] = useState<DiagnosticsSnapshot>(emptyDiagnostics());
  const [announcement, setAnnouncement] = useState("");
  // Consumed by the auto-open itself and by the operator touching the HEALTH button. Deliberately NOT
  // by the bell: every load starts collapsed, so the first click is often the bell, and consuming the
  // latch there would disable the health auto-open for the whole session.
  const autoOpenSpent = useRef(false);
  // Held so group labels do not degrade to raw env ids during the board-switch gap that empties `envs`.
  const heldEnvs = useRef<Readonly<Record<string, EnvState>>>({});
  if (Object.keys(envs).length > 0) heldEnvs.current = envs;
  const gateway = useGateway(open === "gateway");
  const phase = gateway.status?.phase;

  useEffect(() => { setHeld((cur) => pickSnapshot(cur, diagnostics)); }, [diagnostics]);

  const labelFor = (id: string): string => envLabel(heldEnvs.current, id);
  const rows = renderedChecks(held, streamDown);
  const rollup = computeRollup(rows);
  const count = badgeCount(rollup);

  const boardScoped = !showUnassigned && activeBoardId !== null;
  // Computed even when the panel is closed: an ad-hoc task needs an active board, so the button hides
  // itself outside one rather than opening onto nothing (see 🔔's own boardScoped gate, same reason).
  const fixBuilt = boardScoped ? buildFixPreset(rows, labelFor) : null;
  const entries = boardScoped ? boardAttention(attention, boards, activeBoardId) : [];
  const counts = countStates(entries.map((e) => e.record));
  // Pure derivation, not an effect: no render may contain a panel scoped to a board that is not shown.
  const shown: Open = open === "attention" && !boardScoped ? "none" : open;

  useEffect(() => {
    // The latch is spent only on the branch that actually opens: a problem arriving while the bell is
    // open must not forfeit the auto-open for the rest of the page's life. Guards on `shown`, not
    // `open` — a stale "attention" that no longer renders (board left) must not block auto-open.
    if (autoOpenSpent.current || count === 0 || shown !== "none") return;
    autoOpenSpent.current = true;
    setOpen("health");
    setAnnouncement(`System health opened: ${healthPhrase(count, rollup.info)}`);
  }, [count, rollup.info, shown]);

  const toggle = (panel: Open): void => {
    if (panel === "health") autoOpenSpent.current = true;
    setOpen((cur) => (cur === panel ? "none" : panel));
  };

  return (
    <>
      <div className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</div>
      {shown === "attention" && (
        <AttentionFeed entries={entries} envs={heldEnvs.current} onOpen={onOpen}
                       onClose={() => { setOpen("none"); }} />
      )}
      {shown === "health" && (
        <HealthPanel snapshot={held} streamDown={streamDown} labelFor={labelFor}
                     onClose={() => { setOpen("none"); }} onSnapshot={setHeld}
                     onFixIssues={fixBuilt === null ? undefined : () => { onFixIssues(fixBuilt); }} />
      )}
      {shown === "gateway" && (
        <div className="shrink-0 w-80 border-l border-border flex flex-col overflow-hidden bg-card">
          <GatewayPanel status={gateway.status} pending={gateway.pending} error={gateway.error}
                        onToggle={gateway.configure} onEnv={(env) => { gateway.configure({ env }); }}
                        onName={(name) => { gateway.configure({ name }); }} onEnd={gateway.end}
                        onOpenTerminal={onOpen} onClose={() => { setOpen("none"); }} />
        </div>
      )}
      <div className="shrink-0 w-12 border-l border-border flex flex-col items-center pt-3 gap-3">
        {boardScoped && (
          <button type="button" onClick={() => { toggle("attention"); }}
                  aria-expanded={shown === "attention"} aria-controls="attention-panel"
                  className="relative flex items-center justify-center w-8 h-8 rounded-md text-muted-foreground hover:text-foreground aria-expanded:text-foreground before:content-[''] before:absolute before:-left-2 before:top-1/2 before:-translate-y-1/2 before:w-0.5 before:h-[18px] before:rounded-full aria-expanded:before:bg-primary"
                  aria-label={counts.blocked + counts.finished > 0
                    ? `Sessions needing attention: ${String(counts.blocked)} blocked, ${String(counts.finished)} finished`
                    : "Sessions needing attention: none"}>
            <span className="text-lg" aria-hidden>🔔</span>
            <span aria-hidden className="absolute -top-1 -right-2 flex gap-0.5">
              <AttentionBadges counts={counts} scope="" />
            </span>
          </button>
        )}
        <button type="button" onClick={() => { toggle("health"); }}
                aria-expanded={shown === "health"} aria-controls="health-panel"
                className="relative flex items-center justify-center w-8 h-8 rounded-md text-muted-foreground hover:text-foreground aria-expanded:text-foreground before:content-[''] before:absolute before:-left-2 before:top-1/2 before:-translate-y-1/2 before:w-0.5 before:h-[18px] before:rounded-full aria-expanded:before:bg-primary"
                aria-label={`System health: ${healthPhrase(count, rollup.info)}`}>
          <span className="text-lg" aria-hidden>🛟</span>
          {count > 0 && (
            <span aria-hidden className="absolute -top-1 -right-2 min-w-4 px-1 h-4 rounded-full bg-destructive text-destructive-foreground text-[10px] leading-4 text-center">
              {count}
            </span>
          )}
          {count === 0 && rollup.info > 0 && (
            <span aria-hidden className="absolute -top-0 -right-1 w-2 h-2 rounded-full bg-muted-foreground" />
          )}
        </button>
        {gateway.available && (
          <button type="button" onClick={() => { toggle("gateway"); }}
                  aria-expanded={shown === "gateway"} aria-controls="gateway-panel"
                  className="relative flex items-center justify-center w-11 h-11 rounded-md text-muted-foreground hover:text-foreground aria-expanded:text-foreground before:content-[''] before:absolute before:-left-0.5 before:top-1/2 before:-translate-y-1/2 before:w-0.5 before:h-[18px] before:rounded-full aria-expanded:before:bg-primary"
                  aria-label={phase === undefined ? "Phone gateway" : `Phone gateway: ${PHASE_WORD[phase].toLowerCase()}`}>
            <PhoneIcon className="w-5 h-5" />
            {(phase === "running" || phase === "waiting" || phase === "not_working") && (
              <span aria-hidden className={`absolute top-2 right-2 w-2 h-2 rounded-full ring-2 ring-background ${PHASE_DOT[phase]}`} />
            )}
          </button>
        )}
      </div>
    </>
  );
}
