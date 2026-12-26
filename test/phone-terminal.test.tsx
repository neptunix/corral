// @vitest-environment jsdom
import type { BoardState, EnrichedTask } from "@shared/board-schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  back, boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, row, stream, task, type Backend,
} from "./fixtures/phone";
import {
  FakeViewport, FakeWebSocket, fakeTerminalGlobals, resizes, socket, terminal, written,
} from "./fixtures/terminal";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { api, ApiError } from "../web/src/lib/api";
import { RECONNECT_BASE_MS, RESUME_PROBE_MS } from "../web/src/lib/attach";
import { draftKey, readDraft } from "../web/src/lib/message-draft";
import { PhoneApp } from "../web/src/phone/PhoneApp";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./fixtures/terminal")).FakeTerminal }));
vi.mock("@xterm/addon-fit", async () => ({ FitAddon: (await import("./fixtures/terminal")).FakeFitAddon }));

let viewport: FakeViewport;
let resized: () => void;

beforeEach(() => {
  window.history.replaceState(null, "");
  fakeMatchMedia(true);
  ({ resized } = fakeTerminalGlobals());
  viewport = new FakeViewport();
  vi.stubGlobal("visualViewport", viewport);
});
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  window.localStorage.clear(); window.sessionStorage.clear();
});

const PASTE = (body: string) => `\x1b[200~${body}\x1b[201~`;
const soup = (status = "idle"): EnrichedTask => task("t1", "soup", [link("p1", status)]);
const board = (status = "idle", tasks: EnrichedTask[] = [soup(status)]): BoardState => boardState("b1", "Kitchen", tasks);

const view = () => within(screen.getByRole("region", { name: "Terminal" }));
const click = (name: string | RegExp) => { fireEvent.click(view().getByRole("button", { name })); };
const field = () => view().getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const type = (value: string) => { fireEvent.change(field(), { target: { value } }); };
const sendButton = () => view().getByRole<HTMLButtonElement>("button", { name: /^(Send|Insert)$/ });
const label = () => sendButton().getAttribute("aria-label");
const state = () => view().getByTestId("session-state").textContent;
const wake = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); });
const settle = () => act(async () => { await new Promise<void>((r) => { setTimeout(r, 0); }); });

/** The app with p1 open from Recent, its board delivered and its socket up. */
async function openTerminal(status = "idle", over: Partial<Backend> = {}): Promise<Backend> {
  const backend = fakeBackend({ states: { b1: board(status) }, ...over });
  render(<StrictMode><ThemeProvider><PhoneApp /></ThemeProvider></StrictMode>);
  emit(globalState({ recent: [card("b1", soup(status))], waitingByBoard: {} }));
  fireEvent.click(screen.getByRole("button", { name: "name-p1" }));
  await settle();
  act(() => { socket().open(); });
  return backend;
}

describe("the message panel", () => {
  it("opens folded, and the pencil opens it with the field focused", async () => {
    await openTerminal();
    expect(view().queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(document.activeElement).not.toBe(terminal().textarea);
    click("Write a message");
    expect(document.activeElement).toBe(field());
  });

  it("is blurred, not folded, by a tap on the terminal, and left alone by a drag", async () => {
    await openTerminal();
    click("Write a message");
    const box = view().getByTestId("terminal-box");
    fireEvent(box, new MouseEvent("pointerdown", { bubbles: true, clientY: 300 }));
    fireEvent.click(box, { clientY: 200 });
    expect(document.activeElement).toBe(field());
    fireEvent(box, new MouseEvent("pointerdown", { bubbles: true, clientY: 300 }));
    fireEvent.click(box, { clientY: 300 });
    expect(document.activeElement).toBe(document.body);
    expect(field()).toBeTruthy();
  });
});

describe("Send and Insert", () => {
  it("pastes and presses Enter for an idle session, then clears the field", async () => {
    await openTerminal();
    click("Write a message");
    type("run it");
    expect(label()).toBe("Send");
    fireEvent.click(sendButton());
    expect(written()).toEqual([`${PASTE("run it")}\r`]);
    expect(field().value).toBe("");
  });

  it.each([
    ["waiting", { claudeStatus: "waiting", registryStatus: "ok" as const }],
    ["unreadable", { claudeStatus: null, registryStatus: "read-error" as const }],
    ["unknown", { claudeStatus: null, registryStatus: "no-session-ref" as const }],
  ])("only inserts for a %s session", async (_, live) => {
    await openTerminal();
    const base = link("p1", "working");
    emit(board("idle", [task("t1", "soup", [{ ...base, live: { ...base.live!, ...live } }])]));
    click("Write a message");
    type("yes");
    expect(label()).toBe("Insert");
    fireEvent.click(sendButton());
    expect(written()).toEqual([PASTE("yes")]);
  });

  it("only inserts while the stream is down", async () => {
    await openTerminal();
    click("Write a message");
    type("yes");
    vi.useFakeTimers();
    act(() => { stream().onerror?.(); vi.advanceTimersByTime(10_000); });
    expect(label()).toBe("Insert");
  });

  it("changes its name the moment the session starts waiting under a typed draft", async () => {
    await openTerminal("working");
    click("Write a message");
    type("yes");
    expect(label()).toBe("Send");
    emit(board("blocked"));
    expect(label()).toBe("Insert");
    expect(field().value).toBe("yes");
  });

  it("only inserts until the current stream has delivered the board", async () => {
    await openTerminal("idle", { states: {} });
    click("Write a message");
    type("yes");
    expect(label()).toBe("Insert");
    expect(state()).toBe("unknown");
    emit(board());
    expect(label()).toBe("Send");
    expect(state()).toBe("idle");
  });

  it("reads unknown once the card left its board", async () => {
    await openTerminal("working");
    emit(board("idle", []));
    expect(state()).toBe("unknown");
    click("Write a message");
    type("yes");
    expect(label()).toBe("Insert");
  });

  it("reads unknown once the card's link has no live session", async () => {
    await openTerminal("working");
    emit(boardState("b1", "Kitchen", [task("t1", "soup", [{ ...link("p1"), live: null }])], { unassigned: [row("p1", { status: "done" })] }));
    expect(state()).toBe("unknown");
  });

  it("does not trust state from before the phone slept until the server answers", async () => {
    const backend = await openTerminal();
    click("Write a message");
    type("yes");
    backend.states = {};
    await wake();
    await settle();
    expect(label()).toBe("Insert");
    expect(state()).toBe("unknown");
    emit(board());
    expect(label()).toBe("Send");
  });

  it("trusts the state again once the reply lands, without reloading the board list", async () => {
    const backend = await openTerminal();
    backend.calls.length = 0;
    await wake();
    await settle();
    expect(state()).toBe("idle");
    expect([...backend.calls].sort()).toEqual(["/api/state?board=b1", "/api/state?view=recent"]);
  });

  it("keeps the draft and is disabled while the connection is checked or down", async () => {
    await openTerminal();
    click("Write a message");
    expect(sendButton().disabled).toBe(true);
    type("   ");
    expect(sendButton().disabled).toBe(true);
    type("run it");
    expect(sendButton().disabled).toBe(false);
    vi.useFakeTimers();
    act(() => { vi.advanceTimersByTime(RECONNECT_BASE_MS * 2); });
    await wake();
    expect(sendButton().disabled).toBe(true);
    act(() => { vi.advanceTimersByTime(RESUME_PROBE_MS); });
    expect(sendButton().disabled).toBe(false);
    act(() => { socket().serverClose(1006); });
    expect(sendButton().disabled).toBe(true);
    expect(view().getByText(/reconnecting/)).toBeTruthy();
    expect(field().value).toBe("run it");
  });

  it("keeps the draft when nothing was written", async () => {
    await openTerminal();
    click("Write a message");
    type("run it");
    socket().readyState = FakeWebSocket.CLOSED;
    fireEvent.click(sendButton());
    expect(field().value).toBe("run it");
  });
});

describe("an outage", () => {
  it("is announced over the terminal, taking no height from it", async () => {
    await openTerminal();
    vi.useFakeTimers();
    act(() => { stream().onerror?.(); vi.advanceTimersByTime(10_000); });
    const section = screen.getByRole("region", { name: "Terminal" });
    let out = view().getByText(/Connection lost/).parentElement;
    while (out !== null && out !== section && !out.classList.contains("absolute")) out = out.parentElement;
    expect(out?.classList.contains("absolute")).toBe(true);
    expect(out).not.toBe(section);
  });
});

describe("a pane reused within its card", () => {
  const old = (): EnrichedTask["sessions"][number] => {
    const base = link("p1");
    return { ...base, name: "old-p1", sessionId: "sid-old", live: { ...base.live!, status: "unknown", detached: true } };
  };

  it("reads the live link, not the ended one found first", async () => {
    window.sessionStorage.setItem(draftKey("laptop", "sid-old")!, JSON.stringify("words for the old session"));
    const tasks = [task("t1", "soup", [old(), link("p1", "working")])];
    fakeBackend({ states: { b1: board("idle", tasks) } });
    render(<ThemeProvider><PhoneApp /></ThemeProvider>);
    emit(globalState({ recent: [card("b1", tasks[0]!)], waitingByBoard: {} }));
    fireEvent.click(screen.getByRole("button", { name: "name-p1" }));
    await settle();
    act(() => { socket().open(); });
    expect(state()).toBe("working");
    expect(view().getByRole("button", { name: "More" })).toBeTruthy();
    click("Write a message");
    expect(field().value).toBe("");
  });
});

describe("the buttons beside the field", () => {
  it("do not take the focus from it", async () => {
    await openTerminal();
    click("Write a message");
    type("go");
    expect(fireEvent.mouseDown(sendButton())).toBe(false);
    expect(fireEvent.mouseDown(view().getByRole("button", { name: "Type directly" }))).toBe(false);
  });
});

describe("the draft", () => {
  it("typed before the session id is known is stored once it arrives", async () => {
    const unnamed = task("t1", "soup", [{ ...link("p1"), sessionId: null }]);
    fakeBackend({ states: { b1: board("idle", [unnamed]) } });
    render(<ThemeProvider><PhoneApp /></ThemeProvider>);
    emit(globalState({ recent: [card("b1", unnamed)], waitingByBoard: {} }));
    fireEvent.click(screen.getByRole("button", { name: "name-p1" }));
    await settle();
    click("Write a message");
    type("early words");
    expect(window.sessionStorage.length).toBe(0);
    emit(board());
    expect(readDraft(draftKey("laptop", "sid-p1"))).toBe("early words");
  });


  it("survives folding and closing the terminal", async () => {
    await openTerminal();
    click("Write a message");
    type("half a thought");
    click("Fold the message field");
    click("Write a message");
    expect(field().value).toBe("half a thought");
    await back();
    fireEvent.click(screen.getByRole("button", { name: "name-p1" }));
    click("Write a message");
    expect(field().value).toBe("half a thought");
  });
});

describe("the two modes", () => {
  it("switches both ways without reconnecting, and the choice survives a remount", async () => {
    await openTerminal();
    click("Write a message");
    type("kept");
    const sockets = FakeWebSocket.sockets.length;
    click("Type directly");
    expect(view().queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(document.activeElement).toBe(terminal().textarea);
    click("Write a message");
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("kept");
    click("Type directly");
    expect(FakeWebSocket.sockets).toHaveLength(sockets);
    await back();
    fireEvent.click(screen.getByRole("button", { name: "name-p1" }));
    await settle();
    expect(view().queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(view().getByRole("button", { name: "Write a message" })).toBeTruthy();
    expect(document.activeElement).not.toBe(terminal().textarea);
  });

  it("shows the message button in direct mode with the key bar shown and hidden", async () => {
    window.localStorage.setItem("corral.terminal.prefs", JSON.stringify({ scrollSpeed: 3, inputMode: "direct" }));
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.startsWith("(max-width") || query === "(pointer: coarse)",
      addEventListener: () => undefined, removeEventListener: () => undefined,
    }));
    await openTerminal();
    expect(view().getByRole("button", { name: "Escape" })).toBeTruthy();
    expect(view().getByRole("button", { name: "Write a message" })).toBeTruthy();
    fireEvent.pointerDown(view().getByRole("button", { name: "Hide keys" }));
    expect(view().getByRole("button", { name: "Show keys" })).toBeTruthy();
    expect(view().getByRole("button", { name: "Write a message" })).toBeTruthy();
    expect(document.activeElement).not.toBe(terminal().textarea);
  });
});

describe("paste in direct mode", () => {
  async function openDirect(): Promise<void> {
    window.localStorage.setItem("corral.terminal.prefs", JSON.stringify({ scrollSpeed: 3, inputMode: "direct" }));
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.startsWith("(max-width") || query === "(pointer: coarse)",
      addEventListener: () => undefined, removeEventListener: () => undefined,
    }));
    await openTerminal();
  }
  // jsdom has no clipboard, so the prompt asks for the text.
  const pasteAndCancel = async (): Promise<void> => {
    fireEvent.pointerDown(view().getByRole("button", { name: "Paste" }));
    await settle();
    click("Cancel");
  };

  it.each([["had", true], ["did not have", false]])("leaves the focus where it was when the terminal %s it", async (_, had) => {
    await openDirect();
    if (had) act(() => { terminal().focus(); });
    await pasteAndCancel();
    expect(document.activeElement === terminal().textarea).toBe(had);
  });
});

describe("the terminal size", () => {
  const openKeyboard = () => { viewport.set(430); resized(); act(() => { vi.advanceTimersByTime(500); }); };

  it("is not changed by the keyboard in message mode, on a reconnect or a wake check either", async () => {
    await openTerminal();
    const attached = socket().url;
    const first = resizes();
    vi.useFakeTimers();
    click("Write a message");
    openKeyboard();
    expect(resizes()).toEqual(first);

    act(() => { vi.advanceTimersByTime(RECONNECT_BASE_MS * 2); });
    await wake();
    expect(resizes().at(-1)).toBe(first.at(-1));
    act(() => { vi.advanceTimersByTime(RESUME_PROBE_MS); });

    act(() => { socket().serverClose(1006); vi.advanceTimersByTime(60_000); });
    act(() => { socket().open(); });
    expect(socket().url).toBe(attached);
    expect(resizes()).toEqual([first[0]]);
  });

  it("follows the keyboard in direct mode", async () => {
    window.localStorage.setItem("corral.terminal.prefs", JSON.stringify({ scrollSpeed: 3, inputMode: "direct" }));
    await openTerminal();
    const before = resizes().length;
    vi.useFakeTimers();
    openKeyboard();
    expect(resizes().slice(before)).toEqual([JSON.stringify({ type: "resize", cols: 80, rows: 43 })]);
  });
});

describe("the slide under the panel", () => {
  const HEADER = 80;
  /** A 760 px screen: header, then the terminal; the panel is 150 px tall, 8 px off what is below it. */
  function layout(): void {
    const panel = (el: HTMLElement) => el.dataset.testid === "message-panel";
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(760);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return panel(this) ? 150 : 760 - HEADER;
    });
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return panel(this) ? 760 - parseFloat(this.style.bottom) - 150 : HEADER;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, HEADER, 390, 680);
    });
  }
  const slide = () => view().getByTestId("terminal-box").firstElementChild?.getAttribute("style");
  /** `filled` of the 68 rows hold text. */
  function output(filled: number): void {
    Object.assign(terminal(), { rows: 68, lines: Array.from({ length: filled }, () => "x") });
    act(() => { terminal().render(); });
  }

  it("lifts the last line above the panel and keyboard, and not when folded or already visible", async () => {
    viewport.height = 760;
    await openTerminal();
    layout();
    output(68);
    expect(slide()).toBeFalsy();
    click("Write a message");
    expect(slide()).toBe("transform: translateY(-158px);");
    viewport.set(430);
    expect(slide()).toBe("transform: translateY(-488px);");
    output(10);
    expect(slide()).toBeFalsy();
  });

  it("keeps the header on screen when the browser scrolls the visible area", async () => {
    viewport.height = 760;
    await openTerminal();
    viewport.set(430, 120);
    expect(view().getByTestId("terminal-top").getAttribute("style")).toBe("transform: translateY(120px);");
  });
});

describe("the header", () => {
  it("shows the title, state and context, and offers Open card with Back returning to the terminal", async () => {
    await openTerminal();
    const base = link("p1");
    const statusline = {
      v: 1 as const, captured_at: 1, session_id: "sid-p1", account: null, model: "Opus", model_id: null,
      ctx: { pct: 25, tokens: null, window: null }, cost: { usd: null, lines_added: null, lines_removed: null },
      rate: { five_hour: null, seven_day: null }, effort: null, thinking: null, cc_version: null,
    };
    emit(board("idle", [task("t1", "soup", [{ ...base, live: { ...base.live!, statusline } }])]));
    expect(state()).toBe("idle");
    expect(view().getByText("25%")).toBeTruthy();
    expect(view().getByRole("heading", { name: "soup" })).toBeTruthy();
    click("More");
    click("Open card");
    expect(await screen.findByText("Edit task")).toBeTruthy();
    await back();
    await waitFor(() => { expect(screen.queryByText("Edit task")).toBeNull(); });
    expect(view().getByRole("heading", { name: "soup" })).toBeTruthy();
  });

  it("keeps one terminal when a session is started from the card it opened", async () => {
    vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "app" }], repos: [] });
    vi.spyOn(api.tasks, "spawn").mockResolvedValue({ ...link("p9"), sessionId: null, idempotent: false });
    await openTerminal();
    click("More");
    click("Open card");
    fireEvent.click(await screen.findByRole("tab", { name: "▶ Run Claude" }));
    const run = screen.getByRole("button", { name: "Run Claude" });
    await waitFor(() => { expect(run.hasAttribute("disabled")).toBe(false); });
    fireEvent.click(run);
    await waitFor(() => { expect(screen.queryByText("Edit task")).toBeNull(); });
    expect(screen.getAllByRole("region", { name: "Terminal" })).toHaveLength(1);
    await back();
    await waitFor(() => { expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull(); });
    expect(screen.getByRole("heading", { level: 1, name: "Recent" })).toBeTruthy();
  });

  it("closes the session after the confirmation, and leaves the terminal", async () => {
    const close = vi.spyOn(api.tasks, "close").mockResolvedValue({ ok: true });
    await openTerminal();
    click("More");
    click("Close session");
    expect(view().getByTestId("terminal-top").contains(screen.getByRole("dialog"))).toBe(false);
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Close session" }));
    await waitFor(() => { expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull(); });
    expect(close).toHaveBeenCalledWith("b1", "t1", "laptop", "p1", "sid-p1");
  });

  it("keeps the terminal and says why when Close is refused", async () => {
    vi.spyOn(api.tasks, "close").mockRejectedValue(new ApiError("env is unreachable", null));
    await openTerminal();
    click("More");
    click("Close session");
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Close session" }));
    expect(await dialog.findByText("Close failed: env is unreachable")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Terminal" })).toBeTruthy();
  });

  it("treats an already gone pane as closed", async () => {
    vi.spyOn(api.tasks, "close").mockRejectedValue(new ApiError("gone", "no_live_pane"));
    await openTerminal();
    click("More");
    click("Close session");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close session" }));
    await waitFor(() => { expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull(); });
  });

  it("has no menu for a session without a card, and reads its unassigned row", async () => {
    vi.spyOn(api.sessions, "read").mockResolvedValue({ text: "", ctxPct: null, model: null, sessionName: null });
    fakeBackend();
    render(<ThemeProvider><PhoneApp /></ThemeProvider>);
    emit(globalState({ unassigned: [row("p1", { status: "working", tab: "spare" })] }));
    fireEvent.click(screen.getByRole("button", { name: /^More/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Unassigned sessions/ }));
    fireEvent.click(await screen.findByText(/working · app \/ spare/));
    expect(state()).toBe("working");
    expect(view().queryByRole("button", { name: "More" })).toBeNull();
  });

  it("closes its own layer a second after the session ends", async () => {
    await openTerminal();
    vi.useFakeTimers();
    act(() => { socket().serverClose(1000); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull();
  });
});
