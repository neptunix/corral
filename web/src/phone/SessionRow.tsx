import type { EnrichedSessionLink } from "@shared/board-schema";
import { useId, type JSX } from "react";

import { FinishedMark } from "../components/AttentionMarks";
import { TONE_DOT, isLiveLink, sessionStateLabel, sessionStateTone } from "../lib/session-state";

export function SessionRow({ link, onOpen }: {
  readonly link: EnrichedSessionLink; readonly onOpen: () => void;
}): JSX.Element {
  const describedBy = useId();
  const live = isLiveLink(link);
  const state = live ? sessionStateLabel(link.live) : "closed";
  const recap = link.live?.recap ?? "";
  const name = link.name === "" ? `${link.env} · ${link.paneId}` : link.name;
  return (
    <button type="button" onClick={onOpen} aria-label={name} aria-describedby={describedBy}
            className="flex min-h-11 w-full min-w-0 items-center gap-3 py-1 text-left">
      <span aria-hidden className={`h-2.5 w-2.5 shrink-0 rounded-full ${live ? TONE_DOT[sessionStateTone(link.live)] : "border border-slate-500"}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{name}</span>
        <span id={describedBy} className="block truncate text-xs text-muted-foreground">
          {recap === "" ? state : `${state} · ${recap}`}
        </span>
      </span>
      {live && <FinishedMark sessionKey={`${link.env}:${link.paneId}`} />}
      <span aria-hidden className="shrink-0 text-muted-foreground">›</span>
    </button>
  );
}
