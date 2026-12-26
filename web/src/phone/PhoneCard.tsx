import type { EnrichedSessionLink, EnrichedTask, GlobalState } from "@shared/board-schema";
import { isWaiting } from "@shared/session-state";
import { useId, useState, type JSX, type ReactNode } from "react";

import { SessionRow } from "./SessionRow";
import type { Layer } from "./use-phone-nav";
import { CLOSING_STATUS } from "../lib/optimistic";
import { isLiveLink, sessionLinkKey, sessionStateTone, uniqueLinks } from "../lib/session-state";
import { ageLabel } from "../lib/time";

const MIN_CLOSED = 2;

// A close still in flight keeps its own row.
const isFoldable = (s: EnrichedSessionLink): boolean => s.live?.detached === true && s.live.status !== CLOSING_STATUS;

interface Props {
  readonly boardId: string;
  readonly task: EnrichedTask;
  /** The line under the title: the board's name, or the priority. */
  readonly meta: ReactNode;
  readonly atMs: number;
  readonly envs: GlobalState["envs"];
  readonly onPush: (layer: Layer) => void;
}

export function PhoneCard({ boardId, task, meta, atMs, envs, onPush }: Props): JSX.Element {
  const [unfolded, setUnfolded] = useState(false);
  const metaId = useId();
  const ageId = useId();
  const links = uniqueLinks(task.sessions);
  const live = links.filter(isLiveLink);
  const waiting = live.some((s) => isWaiting(s.live));
  const working = live.some((s) => envs[s.env]?.reachable === true && sessionStateTone(s.live) === "working");
  const title = task.title;

  const open = (s: EnrichedSessionLink): void => {
    const at = { env: s.env, paneId: s.paneId, sessionId: s.sessionId, boardId, taskId: task.id, title };
    onPush(isLiveLink(s)
      ? { kind: "session", session: { ...at, awaitAgent: false } }
      : { kind: "restore", ...at, name: s.name });
  };

  const closed = links.filter(isFoldable);
  const folded = !unfolded && closed.length >= MIN_CLOSED;
  const rows = [...links.filter((s) => !isFoldable(s)), ...(folded ? [] : closed)];

  return (
    <li data-waiting={waiting}
        className="min-w-0 rounded-xl border border-border bg-card px-4 py-2 data-[waiting=true]:border-destructive">
      <h2>
        <button type="button" aria-label={title} aria-describedby={`${metaId} ${ageId}`}
                onClick={() => { onPush({ kind: "card", boardId, taskId: task.id }); }}
                className="flex min-h-11 w-full min-w-0 items-start gap-3 py-1 text-left">
          <span className="min-w-0 flex-1">
            <span className="line-clamp-3 font-semibold [overflow-wrap:anywhere]">{title}</span>
            <span id={metaId} className="block truncate text-xs text-muted-foreground">{meta}</span>
          </span>
          <span id={ageId} className="shrink-0 text-xs text-muted-foreground">{working ? "now" : ageLabel(atMs)}</span>
        </button>
      </h2>
      {rows.map((s) => (
        <div key={sessionLinkKey(s)} className="border-t border-border/60">
          <SessionRow link={s} onOpen={() => { open(s); }} />
        </div>
      ))}
      {folded && (
        <button type="button" onClick={() => { setUnfolded(true); }}
                className="min-h-11 w-full border-t border-border/60 text-left text-xs text-muted-foreground">
          {closed.length} closed
        </button>
      )}
    </li>
  );
}
