import type { EnrichedSessionLink, EnrichedTask, GlobalState } from "@shared/board-schema";
import { isWaiting } from "@shared/session-state";
import { useId, useState, type JSX, type ReactNode } from "react";

import { SessionRow } from "./SessionRow";
import type { Layer } from "./use-phone-nav";
import { isLiveLink, sessionLinkKey, sessionStateTone } from "../lib/session-state";
import { sessionItems, type SessionItem } from "../lib/session-tree";
import { ageLabel } from "../lib/time";

const MIN_CLOSED = 2;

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
  const describedBy = useId();
  // A spawn/attach race can persist two links to one session.
  const links = [...new Map(task.sessions.map((s) => [sessionLinkKey(s), s])).values()];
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

  const rows = (items: readonly SessionItem<EnrichedSessionLink>[]): JSX.Element[] => items.map((item) => {
    if (item.kind === "folded") {
      return (
        <button key="folded" type="button" onClick={() => { setUnfolded(true); }}
                className="min-h-11 w-full border-t border-border/60 text-left text-xs text-muted-foreground">
          {item.links.length} closed
        </button>
      );
    }
    return (
      <div key={sessionLinkKey(item.link)} className="border-t border-border/60">
        <SessionRow link={item.link} onOpen={() => { open(item.link); }} />
        {item.children.length > 0 && <div className="ml-1 border-l border-border pl-3">{rows(item.children)}</div>}
      </div>
    );
  });

  return (
    <li data-waiting={waiting}
        className="min-w-0 rounded-xl border border-border bg-card px-4 py-2 data-[waiting=true]:border-destructive">
      <button type="button" aria-label={title} aria-describedby={describedBy}
              onClick={() => { onPush({ kind: "card", boardId, taskId: task.id }); }}
              className="flex min-h-11 w-full min-w-0 items-start gap-3 py-1 text-left">
        <span className="min-w-0 flex-1">
          <h2 className="font-semibold [overflow-wrap:anywhere]">{title}</h2>
          <span id={describedBy} className="block truncate text-xs text-muted-foreground">{meta}</span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{working ? "now" : ageLabel(atMs)}</span>
      </button>
      {rows(sessionItems(links, !unfolded, MIN_CLOSED))}
    </li>
  );
}
