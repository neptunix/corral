import { useCallback, useRef, useState, type JSX } from "react";
import { flushSync } from "react-dom";

import { MessagePanel } from "./MessagePanel";
import { ModeButton, type InputMode } from "./ModeButton";
import { usePanelLayout } from "./panel-layout";
import { PhoneHeader, SCREEN, StreamNotice } from "./PhoneHeader";
import { terminalSession } from "./terminal-session";
import { TerminalMenu } from "./TerminalMenu";
import { useDraft } from "./use-draft";
import type { PhoneData } from "./use-phone-data";
import type { Layer, PhoneNav } from "./use-phone-nav";
import { KeyBar } from "../components/KeyBar";
import { PastePrompt } from "../components/PastePrompt";
import { contextLevelClass } from "../lib/level";
import { draftKey } from "../lib/message-draft";
import { encodeMessage, mayPressEnter } from "../lib/message-send";
import { sessionStateLabel, sessionStateTone, TONE_DOT } from "../lib/session-state";
import { readTerminalPrefs, writeTerminalPrefs } from "../lib/terminal-prefs";
import { TOUCH_TARGETS } from "../lib/touch-targets";
import { closeCardSession } from "../lib/use-card-actions";
import { useClipboardPaste } from "../lib/use-clipboard-paste";
import { useSessionTerminal } from "../lib/use-session-terminal";
import { useVisualViewport } from "../lib/use-visual-viewport";
import { overlayStyle } from "../lib/visual-viewport";

// Further than this between touch and click is a scroll, not a tap.
const TAP_SLOP = 8;
const noop = (): void => undefined;

interface Props {
  readonly layer: Extract<Layer, { readonly kind: "session" }>;
  readonly data: PhoneData;
  readonly nav: PhoneNav;
}

export function PhoneTerminal({ layer, data, nav }: Props): JSX.Element {
  const { env, paneId, boardId, taskId, title, awaitAgent } = layer.session;
  const [mode, setMode] = useState<InputMode>(() => readTerminalPrefs().inputMode);
  const [open, setOpen] = useState(false);
  const [lift, setLift] = useState(0);
  const [menu, setMenu] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const direct = mode === "direct";

  const { remove, push } = nav;
  const leave = useCallback(() => { remove(layer); }, [remove, layer]);
  const {
    containerRef, phase, notice, send, isLive, focus, applicationCursorKeys, ctrlArmed, setCtrlArmed,
    contentBottomPx, onRender,
  } = useSessionTerminal({ env, paneId, awaitAgent, focusOnOpen: false, focusOnTap: direct, onExit: leave });
  const paste = useClipboardPaste(send, isLive, setPasteError);

  const { state, link, sessionId } = terminalSession(layer.session, data);
  const enter = mayPressEnter(state, data.streamDown);
  const [text, setText] = useDraft(draftKey(env, sessionId));
  const pct = state?.statusline?.ctx.pct ?? null;
  const note = notice ?? pasteError;

  const rootRef = useRef<HTMLElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const viewport = useVisualViewport(true);
  const { covered, shift, maxLift } = usePanelLayout({
    rootRef, boxRef, panelRef, viewport, lift, contentBottomPx, onRender,
  });
  const touchedAt = useRef(0);
  const hadFocus = useRef(false);
  const restoreFocus = (): void => { if (hadFocus.current) focus(); };
  // iOS scrolls the visual viewport under the keyboard; direct mode's whole overlay follows it instead.
  const headerShift = direct ? 0 : viewport?.offsetTop ?? 0;

  function key(seq: string): void {
    send(new TextEncoder().encode(seq));
    if (ctrlArmed) setCtrlArmed(false);
  }
  // iOS raises the keyboard only for a focus made inside the tap, so the field must exist first.
  function openPanel(): void {
    flushSync(() => { setMode("message"); setOpen(true); setLift(0); });
    fieldRef.current?.focus();
  }
  function switchTo(next: InputMode): void {
    writeTerminalPrefs({ inputMode: next });
    if (next === "message") { openPanel(); return; }
    flushSync(() => { setMode(next); });
    focus();
  }
  function sendText(): void {
    if (send(encodeMessage(text, enter))) setText("");
  }

  return (
    <>
      {/* iOS shows what is beside a pinned overlay while the keyboard moves. */}
      <div aria-hidden data-testid="terminal-backdrop" className="fixed inset-0 z-50 bg-background" />
      {/* In message mode the keyboard must not resize the terminal, so only direct mode follows it. */}
      <section ref={rootRef} aria-label="Terminal" className={`${SCREEN} overflow-hidden`}
               style={direct ? overlayStyle(viewport) : undefined}>
        <div data-testid="terminal-top" className="relative z-10 shrink-0 bg-background"
             style={headerShift > 0 ? { transform: `translateY(${String(headerShift)}px)` } : undefined}>
          <PhoneHeader title={title === "" ? paneId : title} onBack={nav.pop}
                       {...(link === null ? {} : { more: { waiting: false, problems: false, onOpen: () => { setMenu(true); } } })} />
          <p className="flex min-w-0 items-center gap-1.5 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
            <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${TONE_DOT[sessionStateTone(state)]}`} />
            <span data-testid="session-state" className="min-w-0 truncate">{sessionStateLabel(state)}</span>
            {pct !== null && (
              <span className="shrink-0">· ctx <span className={contextLevelClass(pct)}>{pct}%</span></span>
            )}
            {note !== null && <span role="status" className="min-w-0 flex-1 truncate text-warning">· {note}</span>}
          </p>
          {/* Over the output: a row in the layout would resize the pane when it comes and goes. */}
          <div className="absolute inset-x-0 top-full bg-background">
            <StreamNotice streamDown={data.streamDown} />
          </div>
        </div>

        <div ref={boxRef} data-testid="terminal-box" className="relative min-h-0 flex-1 overflow-hidden"
             onPointerDown={(e) => { touchedAt.current = e.clientY; }}
             onClick={(e) => { if (Math.abs(e.clientY - touchedAt.current) < TAP_SLOP) fieldRef.current?.blur(); }}>
          <div ref={containerRef} className="absolute inset-x-1 inset-y-0 overflow-hidden"
               style={!direct && shift > 0 ? { transform: `translateY(-${String(shift)}px)` } : undefined} />
        </div>

        {direct ? (
          // A hidden key row gives its height back, so what is left of it floats over the output.
          <div className="flex shrink-0 items-stretch has-[[aria-expanded=false]]:absolute has-[[aria-expanded=false]]:bottom-[env(safe-area-inset-bottom)] has-[[aria-expanded=false]]:right-0 has-[[aria-expanded=false]]:w-24">
            <div className="relative min-w-0 flex-1">
              <KeyBar ctrlArmed={ctrlArmed} onCtrlArmedChange={setCtrlArmed} applicationCursorKeys={applicationCursorKeys}
                      // A key press alone must not raise the keyboard.
                      onKey={(seq) => { send(new TextEncoder().encode(seq)); }} refocus={noop}
                      onPaste={() => {
                        hadFocus.current = containerRef.current?.contains(document.activeElement) === true;
                        void paste.read().then((prompted) => { if (!prompted) restoreFocus(); });
                      }} />
            </div>
            <div className="flex items-center border-t border-border p-1 [div:has([aria-expanded=false])>&]:border-t-0">
              <ModeButton to="message" onSwitch={() => { switchTo("message"); }}
                          className="h-9 w-11 rounded border border-primary bg-primary/20" />
            </div>
          </div>
        ) : open ? (
          <MessagePanel
            text={text} onText={setText} enter={enter} ready={phase === "live"} onSend={sendText}
            ctrlArmed={ctrlArmed} onCtrl={setCtrlArmed} onKey={key} applicationCursorKeys={applicationCursorKeys}
            onDirect={() => { switchTo("direct"); }} onFold={() => { setOpen(false); setLift(0); }}
            covered={covered} lift={lift} maxLift={maxLift} onLift={setLift} fieldRef={fieldRef} panelRef={panelRef}
          />
        ) : (
          <button type="button" aria-label="Write a message" onClick={openPanel}
                  style={{ bottom: `${String(covered + 12)}px` }}
                  className="absolute right-3 z-10 mb-[env(safe-area-inset-bottom)] flex h-[50px] w-[50px] items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg">
            <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9}
                 strokeLinejoin="round" aria-hidden><path d="M4 20l1-4L16.5 4.5a2 2 0 0 1 3 3L8 19z" /></svg>
          </button>
        )}
        {/* Outside the header: its transform would capture the dialog, and the panel would paint over it. */}
        {boardId !== null && taskId !== null && link !== null && (
          <TerminalMenu open={menu} offsetTop={headerShift} onDismiss={() => { setMenu(false); }}
                        onOpenCard={() => { fieldRef.current?.blur(); push({ kind: "card", boardId, taskId }); }}
                        session={{
                          name: link.name, taskTitle: title, env, paneId, tabId: link.tabId, sessionId: link.sessionId,
                          status: link.live.status, model: link.live.model, ctxPct: link.live.ctxPct,
                          onClose: async () => {
                            await closeCardSession(boardId, taskId, env, paneId, link.sessionId);
                            data.refresh();
                            leave();
                          },
                        }} />
        )}
        {paste.prompting && (
          <div className={TOUCH_TARGETS}>
            <PastePrompt onCancel={() => { paste.close(); restoreFocus(); }}
                         onText={(t) => { paste.close(); paste.inject(t); restoreFocus(); }} />
          </div>
        )}
      </section>
    </>
  );
}
