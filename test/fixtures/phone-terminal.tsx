import type { BoardState, EnrichedTask } from "@shared/board-schema";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { vi } from "vitest";

import { boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, task, type Backend } from "./phone";
import { FakeViewport, fakeTerminalGlobals, socket } from "./terminal";
import { ThemeProvider } from "../../web/src/components/ThemeProvider";
import { PhoneApp } from "../../web/src/phone/PhoneApp";

export function stubPhone(): { readonly viewport: FakeViewport; readonly resized: () => void } {
  window.history.replaceState(null, "");
  fakeMatchMedia(true);
  const { resized } = fakeTerminalGlobals();
  const viewport = new FakeViewport();
  vi.stubGlobal("visualViewport", viewport);
  return { viewport, resized };
}

export function resetPhone(): void {
  cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  window.localStorage.clear(); window.sessionStorage.clear();
}

export const PASTE = (body: string) => `\x1b[200~${body}\x1b[201~`;
const soup = (status = "idle"): EnrichedTask => task("t1", "soup", [link("p1", status)]);
export const board = (status = "idle", tasks: EnrichedTask[] = [soup(status)]): BoardState => boardState("b1", "Kitchen", tasks);

export const view = () => within(screen.getByRole("region", { name: "Terminal" }));
export const click = (name: string | RegExp) => { fireEvent.click(view().getByRole("button", { name })); };
export const field = () => view().getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
export const type = (value: string) => { fireEvent.change(field(), { target: { value } }); };
export const sendButton = () => view().getByRole<HTMLButtonElement>("button", { name: /^(Send|Insert)$/ });
export const label = () => sendButton().getAttribute("aria-label");
export const state = () => view().getByTestId("session-state").textContent;
export const wake = () => act(async () => { document.dispatchEvent(new Event("visibilitychange")); await Promise.resolve(); });
export const settle = () => act(async () => { await new Promise<void>((r) => { setTimeout(r, 0); }); });

/** The app with p1 open from Recent, its board delivered and its socket up. */
export async function openTerminal(status = "idle", over: Partial<Backend> = {}): Promise<Backend> {
  const backend = fakeBackend({ states: { b1: board(status) }, ...over });
  render(<StrictMode><ThemeProvider><PhoneApp /></ThemeProvider></StrictMode>);
  emit(globalState({ recent: [card("b1", soup(status))], waitingByBoard: {} }));
  fireEvent.click(screen.getByRole("button", { name: "name-p1" }));
  await settle();
  act(() => { socket().open(); });
  return backend;
}

/** `openTerminal` on a touch phone that types straight into the terminal. */
export async function openDirect(): Promise<void> {
  window.localStorage.setItem("corral.terminal.prefs", JSON.stringify({ scrollSpeed: 3, inputMode: "direct" }));
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.startsWith("(max-width") || query === "(pointer: coarse)",
    addEventListener: () => undefined, removeEventListener: () => undefined,
  }));
  await openTerminal();
}
