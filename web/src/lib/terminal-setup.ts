import { Terminal } from "@xterm/xterm";

import { cleanSelection, selectedText } from "./copy-selection";

// Backgrounds carry alpha (8-digit hex) so the frosted-glass panel behind shows through
// (paired with allowTransparency below). selectionBackground is set explicitly because xterm's
// default light-theme selection tint is nearly invisible on the light canvas.
export const TERM_THEME = {
  dark: { background: "#12151dcc", foreground: "#e2e4e9", cursor: "#a99cf5", selectionBackground: "#a99cf54d" },
  light: { background: "#f5f6f8cc", foreground: "#24272f", cursor: "#5b34c9", selectionBackground: "#33415566" },
} as const;

export function createTerminal(theme: keyof typeof TERM_THEME): Terminal {
  // SEC-5: pane output is UNTRUSTED (file names, git/web content the agent fetched). A browser-hosted
  // emulator interpreting escapes is a new sink, so disable every output→input write-back path:
  //  - allowProposedApi off (no experimental APIs).
  //  - windowOptions {} — all window report/response sequences off. The dangerous one is the title
  //    report (CSI 21 t after OSC 2 sets an attacker-controlled title), which would be written back as
  //    if typed — synthetic keystrokes into the live agent. Left-empty = every flag defaults false.
  //  - no clipboard addon → OSC 52 inert; no web-links addon → OSC 8 inert.
  //  DSR (CSI 6n → cursor position) and DA (CSI c → fixed capability string) are core VT and cannot be
  //  disabled, but they only ever emit bounded integers / a constant — no attacker-controlled bytes.
  return new Terminal({
    allowProposedApi: false,
    windowOptions: {},
    allowTransparency: true, // lets the alpha in TERM_THEME.background reveal the frosted panel behind
    // Claude Code's TUI enables mouse reporting, so a plain drag is sent to the app (via onData)
    // and never selects locally — ⌥+drag is the selection path for those panes, not an edge case.
    macOptionClickForcesSelection: true,
    cursorBlink: true,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontSize: 13,
    scrollback: 5000,
    // scrollSensitivity is deliberately left at its default: it saturates at one wheel report per
    // event, a ceiling a trackpad or a finger already reaches (see wheel-gain.ts). The operator's
    // setting is applied by attachWheelGain instead.
    theme: TERM_THEME[theme],
  });
}

/** Keeps the hairline in `frameRef` as tall as the terminal itself; returns the detach. */
export function attachFrameSizing(el: HTMLElement, frameRef: { readonly current: HTMLElement | null }): () => void {
  // A second observer, on the TERMINAL rather than on the box holding it, and it sets the HEIGHT
  // only. xterm rounds down to whole rows, so its box is up to one row shorter than the space it
  // was given, by a different amount at every window size; following it is what keeps the hairline
  // on the last row instead of a ragged distance below it. Observing the element (rather than
  // measuring after fit) also sidesteps the question of when xterm's relayout lands.
  //
  // The width is NOT tracked, because it cannot be: `.xterm` is a plain block element that xterm
  // never sizes (only `.xterm-screen` inside it carries cols × cell width), so it is always exactly
  // as wide as this container. The hairline's left and right edges are therefore the container's,
  // and there is a slice of non-output between the last column and the right edge — wider than one
  // cell, since the fit addon also reserves room for an overview ruler.
  const xtermEl = el.querySelector(".xterm");
  const frameObserver = new ResizeObserver(() => {
    const frame = frameRef.current;
    if (frame === null || !(xtermEl instanceof HTMLElement)) return;
    frame.style.height = `${String(Math.round(xtermEl.getBoundingClientRect().height))}px`;
  });
  if (xtermEl !== null) frameObserver.observe(xtermEl);
  return () => { frameObserver.disconnect(); };
}

export function attachCopyOnSelect(term: Terminal, el: HTMLElement): () => void {
  // Copy-on-select, herdr parity. User-gesture output→clipboard only — OSC 52 stays
  // inert (no clipboard addon, SEC-5). Non-empty guard: a selection *clear* fires the same event
  // and must not wipe the clipboard. localhost is a secure context, so navigator.clipboard exists;
  // a rejected write (focus lost mid-drag) is deliberately ignored.
  let blockSelect = false;
  // Mirrors xterm: off Mac, ⌥-drag is a column selection, where every row starts at the same column.
  const onSelectStart = (e: MouseEvent): void => { blockSelect = e.altKey && !/Mac|iPhone|iPad|iPod/.test(navigator.userAgent); };
  el.addEventListener("mousedown", onSelectStart, true);
  const selSub = term.onSelectionChange(() => {
    const range = term.getSelectionPosition();
    const startCol = blockSelect ? 0 : (range?.start.x ?? 0);
    const raw = blockSelect || range === undefined ? term.getSelection() : selectedText(term.buffer.active, range, term.cols);
    const s = cleanSelection(raw, startCol, blockSelect ? Infinity : term.cols);
    if (s.length > 0) void navigator.clipboard.writeText(s).catch(() => undefined);
  });

  return () => {
    el.removeEventListener("mousedown", onSelectStart, true);
    selSub.dispose();
  };
}

// xterm focuses its textarea on mousedown and contextmenu (long press), which raises a soft keyboard.
export function attachTapFocusGuard(el: HTMLElement, focusOnTapRef: { readonly current: boolean }): () => void {
  const guard = (e: MouseEvent): void => {
    if (!focusOnTapRef.current) e.stopPropagation();
  };
  el.addEventListener("mousedown", guard, true);
  el.addEventListener("contextmenu", guard, true);
  return () => {
    el.removeEventListener("mousedown", guard, true);
    el.removeEventListener("contextmenu", guard, true);
  };
}

/** Bottom of the last non-blank visible row, or of the cursor row if lower, from the top of `el`. */
export function contentBottom(term: Terminal, el: HTMLElement): number {
  const screen = el.querySelector(".xterm-screen");
  if (screen === null) return 0;
  const box = screen.getBoundingClientRect();
  const buffer = term.buffer.active;
  let row = term.rows - 1;
  while (row >= 0 && (buffer.getLine(buffer.viewportY + row)?.translateToString(true).trim() ?? "") === "") row -= 1;
  const cursorRow = buffer.baseY + buffer.cursorY - buffer.viewportY;
  if (cursorRow < term.rows) row = Math.max(row, cursorRow);
  return box.top - el.getBoundingClientRect().top + (row + 1) * (box.height / term.rows);
}
