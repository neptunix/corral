// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, row, task } from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { PhoneApp } from "../web/src/phone/PhoneApp";

// Only the props the shell reads from the frame matter here.
vi.mock("../web/src/components/SessionModal", () => ({
  SessionModal: ({ status }: { readonly status: string }) => <p data-testid="state">{status}</p>,
}));

beforeEach(() => { window.history.replaceState(null, ""); fakeMatchMedia(true); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const state = () => screen.getByTestId("state").textContent;

function openTerminal(): void {
  fakeBackend();
  render(<ThemeProvider><PhoneApp /></ThemeProvider>);
  emit(globalState({ recent: [card("b1", task("t1", "soup", [link("p1", "working")]))], waitingByBoard: {} }));
  fireEvent.click(screen.getByRole("button", { name: "name-p1" }));
  expect(state()).toBe("working");
}

describe("phone terminal state", () => {
  it("reads unknown once the card's link has no live session, whatever Recent last said", () => {
    openTerminal();
    emit(boardState("b1", "Kitchen", [task("t1", "soup", [{ ...link("p1"), live: null }])], { unassigned: [row("p1", { status: "done" })] }));
    expect(state()).toBe("unknown");
  });

  it("reads unknown once the card left its board", () => {
    openTerminal();
    emit(boardState("b1", "Kitchen", []));
    expect(state()).toBe("unknown");
  });
});
