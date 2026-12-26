import type { GatewayConversation } from "@shared/gateway-schema";
import { useState, type JSX } from "react";

import { FOCUS, HOLLOW_DOT, sortConversations } from "../lib/gateway-view";

const ACTION = `shrink-0 min-w-11 min-h-11 text-xs hover:underline disabled:opacity-50 rounded-sm ${FOCUS}`;

function Row({ conversation, disabled, onEnd }: {
  readonly conversation: GatewayConversation;
  readonly disabled: boolean;
  readonly onEnd: (sessionId: string) => void;
}): JSX.Element {
  const [confirm, setConfirm] = useState<"untouched" | "asking" | "answered">("untouched");
  const { sessionId, title, busy, url } = conversation;
  return (
    <li className="relative flex flex-wrap items-start gap-x-2 border-b border-border last:border-b-0">
      <span aria-hidden className={`mt-[18px] w-2 h-2 shrink-0 rounded-full ${
        busy ? "bg-primary animate-pulse motion-reduce:animate-none" : HOLLOW_DOT}`} />
      <span className="sr-only">{busy ? "busy" : "idle"}</span>
      {url === null ? (
        <span className="flex-1 min-w-0 py-3 text-sm text-foreground wrap-anywhere">{title}</span>
      ) : (
        <a className={`flex-1 min-w-0 py-3 text-sm text-foreground hover:underline wrap-anywhere rounded-sm ${FOCUS}`}
           href={url} target="_blank" rel="noopener noreferrer">
          {title}<span aria-hidden className="text-muted-foreground"> ↗</span>
        </a>
      )}
      {/* keeps the title link from widening under a double tap */}
      {confirm === "asking" && <span aria-hidden className="invisible shrink-0 min-w-11 text-xs">Archive</span>}
      {confirm === "asking" ? (
        <div role="group" aria-label="Stop and archive?" className="basis-full flex items-center gap-2 pl-4">
          <span className="mr-auto text-xs text-foreground">Stop and archive?</span>
          <button type="button" disabled={disabled} className={`${ACTION} text-destructive`}
                  onClick={() => {
                    setConfirm("answered");
                    onEnd(sessionId);
                  }}>
            Archive
          </button>
          <button type="button" autoFocus className={`${ACTION} text-right text-muted-foreground hover:text-foreground`}
                  onClick={() => { setConfirm("answered"); }}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" autoFocus={confirm === "answered"} aria-label={`Archive ${title}`}
                className={`${ACTION} text-right text-muted-foreground hover:text-foreground`}
                onClick={() => { setConfirm("asking"); }}>
          Archive
        </button>
      )}
    </li>
  );
}

export function GatewayConversations({ conversations, disabled, onEnd }: {
  readonly conversations: readonly GatewayConversation[];
  readonly disabled: boolean;
  readonly onEnd: (sessionId: string) => void;
}): JSX.Element {
  return (
    <section>
      <h3 className="text-xs uppercase tracking-wide text-muted-foreground">Conversations</h3>
      <ul>
        {sortConversations(conversations).map((c) => (
          <Row key={c.sessionId} conversation={c} disabled={disabled} onEnd={onEnd} />
        ))}
      </ul>
    </section>
  );
}
