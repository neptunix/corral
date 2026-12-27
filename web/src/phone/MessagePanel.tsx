import { useLayoutEffect, useRef, type JSX, type RefObject } from "react";

import { applyStickyCtrl, ARROW_KEYS, arrowSequence, BAR_KEYS, type Arrow } from "../lib/key-bar";
import { ModeButton } from "./ModeButton";
import { PANEL_GAP } from "./panel-layout";

// Finger jitter below this is a tap.
const DRAG_SLOP = 4;
const KEY = "flex h-[42px] min-w-0 flex-1 cursor-pointer select-none items-center justify-center border-l border-border "
  + "font-mono text-[13px] touch-manipulation first:border-l-0 active:bg-muted";

/** The one character `next` adds to `prev`, if that is all that changed. */
function insertedChar(prev: string, next: string): string | null {
  if (next.length !== prev.length + 1) return null;
  let at = 0;
  while (at < prev.length && prev[at] === next[at]) at += 1;
  return prev === next.slice(0, at) + next.slice(at + 1) ? next.charAt(at) : null;
}

// A span without tabindex cannot take focus, so the keyboard never flickers (see KeyBar).
function Key({ label, name, onPress, pressed }: {
  readonly label: string; readonly name: string; readonly onPress: () => void; readonly pressed?: boolean;
}): JSX.Element {
  return (
    <span role="button" aria-label={name} {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
          className={`${KEY} ${pressed === true ? "bg-primary text-primary-foreground" : ""}`}
          onMouseDown={(e) => { e.preventDefault(); }}
          onPointerDown={(e) => { e.preventDefault(); onPress(); }}>{label}</span>
  );
}

interface Props {
  readonly text: string;
  readonly onText: (text: string) => void;
  /** Whether sending also presses Enter. */
  readonly enter: boolean;
  readonly ready: boolean;
  readonly onSend: () => void;
  readonly ctrlArmed: boolean;
  readonly onCtrl: (armed: boolean) => void;
  /** Writes to the session and spends an armed ctrl. */
  readonly onKey: (seq: string) => void;
  readonly applicationCursorKeys: () => boolean;
  readonly onDirect: () => void;
  readonly onFold: () => void;
  readonly covered: number;
  readonly lift: number;
  readonly maxLift: number;
  readonly onLift: (lift: number) => void;
  readonly fieldRef: RefObject<HTMLTextAreaElement | null>;
  readonly panelRef: RefObject<HTMLDivElement | null>;
}

export function MessagePanel({
  text, onText, enter, ready, onSend, ctrlArmed, onCtrl, onKey, applicationCursorKeys, onDirect, onFold,
  covered, lift, maxLift, onLift, fieldRef, panelRef,
}: Props): JSX.Element {
  const drag = useRef<{ readonly y: number; readonly from: number } | null>(null);
  const dragged = useRef(false);
  const shown = Math.min(lift, maxLift);

  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (el === null) return;
    el.style.height = "auto";
    el.style.height = `${String(el.scrollHeight)}px`;
  }, [text, fieldRef]);

  // Caught on change: soft keyboards often give no usable keydown.
  function change(next: string): void {
    const typed = ctrlArmed ? insertedChar(text, next) : null;
    if (typed === null) onText(next);
    else onKey(applyStickyCtrl(typed, true).text);
  }

  const arrow = (id: Arrow): JSX.Element | null => {
    const key = ARROW_KEYS.find((a) => a.id === id);
    return key === undefined ? null : (
      <Key label={key.label} name={key.title}
           onPress={() => { onKey(arrowSequence(id, { applicationCursorKeys: applicationCursorKeys(), ctrl: ctrlArmed })); }} />
    );
  };
  const name = enter ? "Send" : "Insert";

  return (
    <div ref={panelRef} data-testid="message-panel" style={{ bottom: `${String(covered + PANEL_GAP + shown)}px` }}
         // Taps on the panel itself must not close the keyboard.
         onMouseDown={(e) => { if (e.target !== fieldRef.current) e.preventDefault(); }}
         className={`absolute left-[max(0.5rem,env(safe-area-inset-left))] right-[max(0.5rem,env(safe-area-inset-right))] z-10 rounded-[18px] border border-border bg-card/95 shadow-2xl ${
           covered === 0 ? "mb-[env(safe-area-inset-bottom)]" : ""}`}>
      <button type="button" aria-label="Fold the message field" // Reaches above the panel: 44 px to hit, 24 px of layout.
              className="relative mx-auto -mt-5 flex h-11 w-32 cursor-grab touch-none justify-center pt-[26px]"
              onPointerDown={(e) => {
                dragged.current = false;
                drag.current = { y: e.clientY, from: shown };
                if ("setPointerCapture" in e.currentTarget) e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (drag.current === null) return;
                const by = drag.current.y - e.clientY;
                if (!dragged.current && Math.abs(by) < DRAG_SLOP) return;
                dragged.current = true;
                onLift(Math.max(0, Math.min(maxLift, drag.current.from + by)));
              }}
              onPointerUp={() => { drag.current = null; }}
              onPointerCancel={() => { drag.current = null; }}
              onClick={() => { if (!dragged.current) onFold(); dragged.current = false; }}>
        <span aria-hidden className="h-1 w-9 rounded-full bg-muted-foreground/60" />
      </button>
      <div className="flex items-end gap-2 pb-2 pl-4 pr-2.5">
        <textarea ref={fieldRef} aria-label="Message" placeholder="Message" rows={1} value={text}
                  onChange={(e) => { change(e.target.value); }}
                  className="max-h-28 [@media(max-height:500px)]:max-h-14 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-2 text-base leading-6 text-foreground outline-none" />
        <button type="button" aria-label={name} disabled={!ready || text.trim() === ""}
                onMouseDown={(e) => { e.preventDefault(); }} onClick={onSend}
                className="flex h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-50 data-[insert=true]:px-4"
                data-insert={!enter}>
          {enter ? (
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}
                 strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 19V5M6 11l6-6 6 6" /></svg>
          ) : "Insert"}
        </button>
      </div>
      <div className="flex overflow-hidden rounded-b-[17px] border-t border-border">
        {BAR_KEYS.map((k) => <Key key={k.id} label={k.label} name={k.title} onPress={() => { onKey(k.seq); }} />)}
        <Key label="ctrl" name="Ctrl" pressed={ctrlArmed} onPress={() => { onCtrl(!ctrlArmed); }} />
        {arrow("up")}
        {arrow("down")}
        <Key label="⏎" name="Enter" onPress={() => { onKey("\r"); }} />
        <ModeButton to="direct" onSwitch={onDirect} className="h-[42px] min-w-0 flex-[1.35] border-l border-border bg-primary/20" />
      </div>
    </div>
  );
}
