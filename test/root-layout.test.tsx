// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boardFrame, boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, task,
} from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { Root } from "../web/src/Root";

// Only the layout is under test; the terminal itself is covered by phone-terminal.test.tsx.
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    textarea = undefined;
    options = {};
    loadAddon(): void { /* no addon */ }
    open(): void { /* no DOM */ }
    focus(): void { /* no focus */ }
    write(): void { /* no output */ }
    dispose(): void { /* nothing */ }
    getSelection(): string { return ""; }
    scrollToBottom(): void { /* unused */ }
    onData() { return { dispose: () => undefined }; }
    onSelectionChange() { return { dispose: () => undefined }; }
    onRender() { return { dispose: () => undefined }; }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit(): void { /* no layout */ }
    proposeDimensions(): undefined { return undefined; }
  },
}));

class FakeWebSocket {
  readyState = 0;
  binaryType = "";
  send(): void { /* unused */ }
  close(): void { /* unused */ }
}

beforeEach(() => { window.history.replaceState(null, ""); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const kitchen = [task("t1", "soup", [link("p1")])];

function start(phone: boolean) {
  const media = fakeMatchMedia(phone);
  fakeBackend({ boards: [boardFrame("b1", "Kitchen", kitchen)], states: { b1: boardState("b1", "Kitchen", kitchen) } });
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("ResizeObserver", class { observe(): void { /* no layout */ } disconnect(): void { /* nothing */ } });
  render(<StrictMode><ThemeProvider><Root /></ThemeProvider></StrictMode>);
  return media;
}

const bottomBar = () => screen.queryByRole("navigation", { name: "Sections" });
const sideRail = () => screen.queryByRole("button", { name: /Sessions needing attention/ });
const onPhone = () => { expect(bottomBar()).not.toBeNull(); expect(sideRail()).toBeNull(); };
const onDesktop = () => { expect(sideRail()).not.toBeNull(); expect(bottomBar()).toBeNull(); };

describe("Root layout", () => {
  it("renders the phone shell or the desktop app, never both", async () => {
    const media = start(true);
    onPhone();
    media.set(false);
    await waitFor(onDesktop);
  });

  it("follows the media query with a terminal open", async () => {
    const media = start(true);
    emit(globalState({ recent: [card("b1", kitchen[0]!)], waitingByBoard: {} }));
    fireEvent.click(screen.getByRole("button", { name: /name-p1/ }));
    media.set(false);
    await waitFor(onDesktop);
  });
});
