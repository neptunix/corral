import type { Terminal } from "@xterm/xterm";

import { applyStickyCtrl } from "./key-bar";
import { formatPaste } from "./paste";
import { attachCommittedTextInput } from "./text-input";

interface Args {
  readonly term: Terminal;
  readonly el: HTMLElement;
  readonly ws: WebSocket;
  readonly isLive: () => boolean;
  readonly ctrlArmedRef: { readonly current: boolean };
  readonly setCtrlArmed: (v: boolean) => void;
}

/** Every path that writes to the pane: typing, paste, IM text and the returned `send`. */
export function attachTerminalInput({ term, el, ws, isLive, ctrlArmedRef, setCtrlArmed }: Args): {
  readonly send: (bytes: Uint8Array<ArrayBuffer>) => boolean;
  readonly detach: () => void;
} {
  // Keystrokes → binary frame (the bridge treats binary as raw input); resize → text frame (JSON control).
  const dataSub = term.onData((raw) => {
    // Drop input while buffering a not-yet-live session: output is hidden during "starting…", so any
    // keystroke would be blind — typed into a terminal the operator can't see. Flows once goLive fires.
    if (!isLive()) return;
    // Sticky Ctrl from the on-screen bar lands here, not on the beforeinput path: a soft
    // keyboard produces an ordinary keydown, so the character reaches xterm's own input handler
    // and arrives as onData. See lib/key-bar.ts for why only single characters consume it.
    const { text: d, consumed } = applyStickyCtrl(raw, ctrlArmedRef.current);
    if (consumed) setCtrlArmed(false);
    if (ws.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(d));
  });

  // Why corral brackets pastes itself instead of letting xterm do it: see formatPaste in lib/paste.ts.
  // CAPTURE phase is load-bearing here: xterm listens for "paste" on its textarea AND its element, both
  // descendants of `el`, and capture runs outer→inner, so this fires first and stopPropagation means
  // xterm never sees the event. preventDefault is separately required to stop the browser's default
  // insertion into the helper textarea.
  const onPasteCapture = (e: ClipboardEvent): void => {
    const text = e.clipboardData?.getData("text/plain") ?? "";
    // No text — an image, or no clipboardData at all. Fall through untouched: xterm's own handler
    // gates on `ev.clipboardData &&` and does nothing without text either, so nothing is lost.
    if (text === "") return;
    e.preventDefault();
    e.stopPropagation();
    // Taking over the paste path means inheriting its cleanup. xterm's paste() ends with
    // `textarea.value = ''`, and rightClickHandler seeds that helper textarea with the current
    // selection on EVERY right-click (unconditionally — the rightClickSelectsWord option gates only
    // the word-select). Skipping the clear would leave stale, selected text in it for a later
    // composition/input path to read.
    const helper = term.textarea;
    if (helper !== undefined) helper.value = "";
    // Gated exactly like onData above: output is hidden until live, so a paste then would be blind.
    // KNOWN LIMIT: one paste is one binary frame, so a clipboard larger than WS_MAX_PAYLOAD (64 KB,
    // config.ts) trips the server's ws maxPayload and closes the socket (1009) instead of degrading.
    // Pre-existing rather than introduced here — xterm's own paste path had the same single-frame
    // shape — and deliberately left as-is (owner call, 2026-07-17). The fix, if it ever earns its
    // keep, is to chunk INSIDE the bracketed block: the markers already make split delivery safe
    // (measured — a 3.4 KB paste reaches the pane as ~4 pty reads and the receiver reassembles it).
    if (isLive() && ws.readyState === WebSocket.OPEN) ws.send(formatPaste(text));
  };
  el.addEventListener("paste", onPasteCapture, true);

  // IM-routed keystrokes (ibus/fcitx → keydown "Process"/229) never reach term.onData — see
  // lib/text-input.ts. Same live/OPEN gate, plus the scroll-to-bottom triggerDataEvent would have done.
  const helperTextarea = term.textarea;
  const detachTextInput = helperTextarea === undefined
    ? () => undefined
    : attachCommittedTextInput(helperTextarea, (raw) => {
      if (!isLive() || ws.readyState !== WebSocket.OPEN) return;
      // An armed Ctrl consumes exactly one character, whether or not it maps to a control code:
      // leaving it armed after an unmappable key would silently modify some later, unrelated one.
      const { text, consumed } = applyStickyCtrl(raw, ctrlArmedRef.current);
      if (consumed) setCtrlArmed(false);
      ws.send(new TextEncoder().encode(text));
      if (term.options.scrollOnUserInput === true) term.scrollToBottom();
    });

  // Bridge for the drop handler to inject uploaded file paths over the same binary keystroke channel.
  // Guarded on `live` + OPEN like onData, so a drop during "starting…" or after close is a safe no-op.
  const send = (bytes: Uint8Array<ArrayBuffer>): boolean => {
    if (!isLive() || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(bytes);
    return true;
  };

  return {
    send,
    detach: () => {
      el.removeEventListener("paste", onPasteCapture, true);
      detachTextInput();
      dataSub.dispose();
    },
  };
}
