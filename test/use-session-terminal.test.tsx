// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SessionModal } from "../web/src/components/SessionModal";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { ATTACH_LIVE_AFTER_MS, ATTACH_RETRY_DELAY_MS, RECONNECT_BASE_MS, RECONNECT_MAX_MS, RESUME_PROBE_MS } from "../web/src/lib/attach";
import { useSessionTerminal } from "../web/src/lib/use-session-terminal";

const xterm = vi.hoisted(() => ({
  terminals: [] as {
    textarea: HTMLTextAreaElement;
    wheels: number;
    rows: number;
    lines: string[];
    cursorY: number;
    baseY: number;
    viewportY: number;
    render: () => void;
  }[],
}));

// Imitates the one real behaviour under test: `.xterm` focuses its textarea on mousedown and contextmenu.
vi.mock("@xterm/xterm", () => {
  class Terminal {
    cols = 80;
    rows = 4;
    lines: string[] = [];
    cursorY = 0;
    baseY = 0;
    viewportY = 0;
    wheels = 0;
    textarea = document.createElement("textarea");
    options = {};
    modes = { applicationCursorKeysMode: false };
    private renderers = new Set<() => void>();
    constructor() { xterm.terminals.push(this); }
    get buffer() {
      const { cursorY, baseY, viewportY, lines } = this;
      return {
        active: {
          cursorY, baseY, viewportY,
          getLine: (y: number) => ({ translateToString: () => lines[y] ?? "" }),
        },
      };
    }
    loadAddon(): void { /* fit addon */ }
    open(el: HTMLElement): void {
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
    write(): void { /* not asserted */ }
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
  return { Terminal };
});

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit(): void { /* no layout in jsdom */ }
    proposeDimensions(): undefined { return undefined; }
  },
}));

class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static sockets: FakeWebSocket[] = [];
  readyState = 0;
  binaryType = "";
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor() { FakeWebSocket.sockets.push(this); }
  send(data: unknown): void { this.sent.push(data); }
  close(): void { this.readyState = FakeWebSocket.CLOSED; }
  open(): void { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  serverClose(code: number): void { this.readyState = FakeWebSocket.CLOSED; this.onclose?.({ code, reason: "" }); }
}

type Args = Parameters<typeof useSessionTerminal>[0];

const base: Args = {
  env: "work-local", paneId: "w1:p1", awaitAgent: false,
  focusOnOpen: true, focusOnTap: true, onExit: () => undefined,
};

function mount(over: Partial<Args> = {}) {
  let latest: ReturnType<typeof useSessionTerminal> | undefined;
  function Host(props: Args): JSX.Element {
    latest = useSessionTerminal(props);
    return <div ref={latest.containerRef} />;
  }
  const ui = (args: Args) => <ThemeProvider><Host {...args} /></ThemeProvider>;
  const view = render(ui({ ...base, ...over }));
  return {
    get t() {
      if (latest === undefined) throw new Error("hook did not run");
      return latest;
    },
    update: (next: Partial<Args>) => { view.rerender(ui({ ...base, ...over, ...next })); },
  };
}

function socket(): FakeWebSocket {
  const ws = FakeWebSocket.sockets.at(-1);
  if (ws === undefined) throw new Error("no socket was created");
  return ws;
}

function terminal() {
  const term = xterm.terminals.at(-1);
  if (term === undefined) throw new Error("no terminal was created");
  return term;
}

function xtermRoot(): HTMLElement {
  const root = terminal().textarea.parentElement;
  if (root === null) throw new Error("terminal is not open");
  return root;
}

function open(): void { act(() => { socket().open(); }); }
function drop(code = 1006): void { act(() => { socket().serverClose(code); }); }
function tick(ms: number): void { act(() => { vi.advanceTimersByTime(ms); }); }
function wake(): void { act(() => { document.dispatchEvent(new Event("visibilitychange")); }); }
function reconnect(): void { drop(); tick(60_000); }

beforeEach(() => {
  FakeWebSocket.sockets = [];
  xterm.terminals.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("ResizeObserver", class {
    observe(): void { /* layout is not under test */ }
    disconnect(): void { /* nothing observed */ }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("useSessionTerminal phase", () => {
  it("is checking from waking until the probe ends, then live again", () => {
    const h = mount();
    open();
    expect(h.t.phase).toBe("live");
    tick(RECONNECT_BASE_MS * 2);

    wake();
    expect(h.t.phase).toBe("checking");
    tick(RESUME_PROBE_MS - 1);
    expect(h.t.phase).toBe("checking");
    tick(1);
    expect(h.t.phase).toBe("live");
  });

  it("goes from checking to reconnecting when the probe finds the socket dead", () => {
    const h = mount();
    open();
    tick(RECONNECT_BASE_MS * 2);

    wake();
    socket().readyState = FakeWebSocket.CLOSED;
    tick(RESUME_PROBE_MS);

    expect(h.t.phase).toBe("reconnecting");
    open();
    expect(h.t.phase).toBe("live");
  });

  it("does not stay checking when a boot retry replaces the probed socket", () => {
    const h = mount({ awaitAgent: true });
    open();
    wake();
    drop(4001);
    tick(ATTACH_RETRY_DELAY_MS);
    open();
    tick(ATTACH_LIVE_AFTER_MS);
    expect(h.t.phase).toBe("live");
  });

  it("carries the header's texts in notice", () => {
    const h = mount({ awaitAgent: true });
    expect([h.t.phase, h.t.notice]).toEqual(["starting", "starting session…"]);
    open();
    drop();
    expect([h.t.phase, h.t.notice]).toEqual(["reconnecting", "reconnecting…"]);
  });

  it("adds the attempt count and reason once the backoff is at its cap", () => {
    const h = mount();
    open();
    tick(RECONNECT_MAX_MS);
    for (let i = 0; i < 12; i++) reconnect();
    drop();
    expect(h.t.notice).toMatch(/^reconnecting… \(attempt \d+, .+\)$/);
  });

  it("is closed with the close message after a final close", () => {
    const h = mount();
    open();
    drop(1009);
    expect(h.t.phase).toBe("closed");
    expect(h.t.notice).not.toBeNull();
  });
});

describe("useSessionTerminal send", () => {
  it("writes only to a live, open socket and says which", () => {
    const h = mount();
    const bytes = new Uint8Array([97]);
    expect(h.t.send(bytes)).toBe(false);
    open();
    expect(h.t.send(bytes)).toBe(true);
    expect(socket().sent).toContain(bytes);
    drop();
    expect(h.t.send(bytes)).toBe(false);
  });

  it("refuses while the session is still starting", () => {
    const h = mount({ awaitAgent: true });
    open();
    expect(h.t.send(new Uint8Array([97]))).toBe(false);
  });
});

describe("a socket that closes during the wake probe", () => {
  it("is not live, though the phase is still checking", () => {
    const h = mount();
    open();
    expect(h.t.isLive()).toBe(true);
    tick(RECONNECT_BASE_MS * 2);
    wake();
    drop();
    expect(h.t.phase).toBe("checking");
    expect(h.t.isLive()).toBe(false);
  });

  it("refuses a drop in SessionModal", () => {
    render(
      <ThemeProvider>
        <SessionModal
          env="work-local" envLabel="work-local" paneId="w1:p1" canAttachFiles status="idle"
          claudeStatus={null} waitingFor={null} remoteControl={null} registryStatus={null}
          onClose={() => undefined}
        />
      </ThemeProvider>,
    );
    open();
    tick(RECONNECT_BASE_MS * 2);
    wake();
    drop();
    fireEvent.drop(xtermRoot(), { dataTransfer: { types: ["Files"], files: [new File(["a"], "a.txt")] } });
    expect(screen.getByText(/session is not live/)).toBeTruthy();
    expect(screen.queryByText(/reconnecting/)).toBeNull();
  });
});

describe("useSessionTerminal focus", () => {
  it("never focuses with focusOnOpen false, on open or on reconnect", () => {
    mount({ focusOnOpen: false });
    open();
    reconnect();
    expect(xterm.terminals).toHaveLength(2);
    expect(document.activeElement).toBe(document.body);
  });

  it("focuses on open with focusOnOpen true", () => {
    mount();
    expect(document.activeElement).toBe(terminal().textarea);
  });

  it("lets a tap focus xterm with focusOnTap true", () => {
    mount({ focusOnOpen: false });
    xtermRoot().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.activeElement).toBe(terminal().textarea);
  });

  it.each(["mousedown", "contextmenu"])("keeps %s from raising the keyboard with focusOnTap false", (type) => {
    mount({ focusOnOpen: false, focusOnTap: false });
    xtermRoot().dispatchEvent(new MouseEvent(type, { bubbles: true }));
    expect(document.activeElement).toBe(document.body);
  });

  it("still scrolls a mouse-reporting app by touch with focusOnTap false", () => {
    mount({ focusOnOpen: false, focusOnTap: false });
    const screen = xtermRoot().firstElementChild;
    if (screen === null) throw new Error("no screen");
    const touch = (type: string, clientY: number): void => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, "touches", { value: [{ clientX: 0, clientY, target: screen }] });
      screen.dispatchEvent(e);
    };
    touch("touchstart", 100);
    touch("touchmove", 60);
    expect(terminal().wheels).toBeGreaterThan(0);
  });

  it("applies a focus mode change to the open terminal without reconnecting", () => {
    const h = mount({ focusOnOpen: false, focusOnTap: false });
    open();
    h.update({ focusOnOpen: true, focusOnTap: true });
    expect(FakeWebSocket.sockets).toHaveLength(1);
    expect(xterm.terminals).toHaveLength(1);
    xtermRoot().dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(document.activeElement).toBe(terminal().textarea);
  });

  it("focus and blur move the keyboard on request", () => {
    const h = mount({ focusOnOpen: false });
    act(() => { h.t.focus(); });
    expect(document.activeElement).toBe(terminal().textarea);
    act(() => { h.t.blur(); });
    expect(document.activeElement).toBe(document.body);
  });
});

describe("useSessionTerminal exit", () => {
  it("calls the latest onExit 1 s after a normal exit, without reconnecting on a new callback", () => {
    const first = vi.fn();
    const second = vi.fn();
    const h = mount({ onExit: first });
    open();
    drop(1000);
    tick(600);
    h.update({ onExit: second });
    expect(FakeWebSocket.sockets).toHaveLength(1);
    tick(400);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe("useSessionTerminal content", () => {
  it("keeps onRender subscribers across a reconnect until they unsubscribe", () => {
    const h = mount();
    open();
    const cb = vi.fn();
    const off = h.t.onRender(cb);
    terminal().render();
    reconnect();
    terminal().render();
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    terminal().render();
    expect(cb).toHaveBeenCalledTimes(2);
  });

  /** A 4-row screen of 10 px rows that starts 5 px below the container's top. */
  function layout(): void {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.className === "xterm-screen" ? new DOMRect(0, 105, 80, 40) : new DOMRect(0, 100, 80, 50);
    });
  }

  it("ends at the last non-blank visible row", () => {
    const h = mount();
    layout();
    Object.assign(terminal(), { lines: ["a", "b", "   ", ""] });
    expect(h.t.contentBottomPx()).toBe(25);
  });

  it("ends at the cursor row when that is lower", () => {
    const h = mount();
    layout();
    Object.assign(terminal(), { lines: ["a"], cursorY: 2 });
    expect(h.t.contentBottomPx()).toBe(35);
  });

  it("reads the rows in view and ignores a cursor scrolled out of it", () => {
    const h = mount();
    layout();
    Object.assign(terminal(), { lines: ["", "x"], baseY: 10, viewportY: 1, cursorY: 0 });
    expect(h.t.contentBottomPx()).toBe(15);
  });
});
