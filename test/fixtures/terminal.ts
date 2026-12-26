import { act } from "@testing-library/react";
import { vi } from "vitest";

// Stands in for layout: a 10 px row, and the nearest pinned height above the terminal, else the window's.
function rowsFor(el: HTMLElement): number {
  for (let e: HTMLElement | null = el; e !== null; e = e.parentElement) {
    if (e.style.height.endsWith("px")) return Math.floor(parseFloat(e.style.height) / 10);
  }
  return Math.floor(window.innerHeight / 10);
}

export class FakeTerminal {
  static all: FakeTerminal[] = [];
  cols = 80;
  rows = 24;
  lines: string[] = [];
  wheels = 0;
  textarea = document.createElement("textarea");
  options = {};
  modes = { applicationCursorKeysMode: false };
  cursorY = 0;
  baseY = 0;
  viewportY = 0;
  element: HTMLElement | null = null;
  private renderers = new Set<() => void>();
  constructor() { FakeTerminal.all.push(this); }
  get buffer() {
    const { cursorY, baseY, viewportY, lines } = this;
    return { active: { cursorY, baseY, viewportY, getLine: (y: number) => ({ translateToString: () => lines[y] ?? "" }) } };
  }
  loadAddon(addon: { activate?: (t: FakeTerminal) => void }): void { addon.activate?.(this); }
  open(el: HTMLElement): void {
    this.element = el;
    const root = document.createElement("div");
    root.className = "xterm";
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    root.append(screen, this.textarea);
    el.append(root);
    root.addEventListener("mousedown", () => { this.focus(); });
    root.addEventListener("contextmenu", () => { this.focus(); });
    root.addEventListener("wheel", () => { this.wheels += 1; });
  }
  focus(): void { this.textarea.focus(); }
  blur(): void { this.textarea.blur(); }
  write(): void { /* output is not asserted */ }
  dispose(): void { this.textarea.parentElement?.remove(); this.renderers.clear(); }
  scrollToBottom(): void { /* not reached */ }
  getSelection(): string { return ""; }
  onData(): { dispose: () => void } { return { dispose: () => undefined }; }
  onSelectionChange(): { dispose: () => void } { return { dispose: () => undefined }; }
  onRender(cb: () => void): { dispose: () => void } {
    this.renderers.add(cb);
    return { dispose: () => { this.renderers.delete(cb); } };
  }
  render(): void { for (const cb of this.renderers) cb(); }
}

export class FakeFitAddon {
  private term: FakeTerminal | null = null;
  activate(term: FakeTerminal): void { this.term = term; }
  proposeDimensions(): { cols: number; rows: number } | undefined {
    const el = this.term?.element;
    return el === null || el === undefined ? undefined : { cols: 80, rows: rowsFor(el) };
  }
  fit(): void {
    const next = this.proposeDimensions();
    if (next !== undefined && this.term !== null) Object.assign(this.term, next);
  }
}

export class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static sockets: FakeWebSocket[] = [];
  readyState = 0;
  binaryType = "";
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) { FakeWebSocket.sockets.push(this); }
  send(data: unknown): void { this.sent.push(data); }
  close(): void { this.readyState = FakeWebSocket.CLOSED; }
  open(): void { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  serverClose(code: number): void { this.readyState = FakeWebSocket.CLOSED; this.onclose?.({ code, reason: "" }); }
}

const observers = new Set<() => void>();

/** Stubs the socket and ResizeObserver; `resized` delivers a layout change to every observer. */
export function fakeTerminalGlobals(): { readonly resized: () => void } {
  FakeWebSocket.sockets = [];
  FakeTerminal.all = [];
  observers.clear();
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly cb: () => void) {}
    observe(): void { observers.add(this.cb); }
    disconnect(): void { observers.delete(this.cb); }
  });
  return { resized: () => { act(() => { for (const cb of observers) cb(); }); } };
}

export function socket(): FakeWebSocket {
  const ws = FakeWebSocket.sockets.at(-1);
  if (ws === undefined) throw new Error("no socket was created");
  return ws;
}

export function terminal(): FakeTerminal {
  const term = FakeTerminal.all.at(-1);
  if (term === undefined) throw new Error("no terminal was created");
  return term;
}

/** What was typed into the pane, one string per write. */
export const written = (): string[] => socket().sent
  .filter((d): d is Uint8Array => typeof d !== "string")
  .map((d) => new TextDecoder().decode(d));

export const resizes = (): string[] => socket().sent.filter((d): d is string => typeof d === "string");

export class FakeViewport {
  height = window.innerHeight;
  offsetTop = 0;
  private listeners = new Set<() => void>();
  addEventListener(_: string, cb: () => void): void { this.listeners.add(cb); }
  removeEventListener(_: string, cb: () => void): void { this.listeners.delete(cb); }
  set(height: number, offsetTop = 0): void {
    this.height = height;
    this.offsetTop = offsetTop;
    act(() => { for (const cb of this.listeners) cb(); });
  }
}
