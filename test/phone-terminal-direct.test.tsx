// @vitest-environment jsdom
import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PASTE, click, openDirect, openTerminal, resetPhone, settle, stubPhone, view,
} from "./fixtures/phone-terminal";
import { type FakeViewport, resizes, terminal, written } from "./fixtures/terminal";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./fixtures/terminal")).FakeTerminal }));
vi.mock("@xterm/addon-fit", async () => ({ FitAddon: (await import("./fixtures/terminal")).FakeFitAddon }));

let viewport: FakeViewport;
let resized: () => void;

beforeEach(() => { ({ viewport, resized } = stubPhone()); });
afterEach(resetPhone);

describe("direct mode", () => {
  it("shows the message button in direct mode with the key bar shown and hidden", async () => {
    await openDirect();
    expect(view().getByRole("button", { name: "Escape" })).toBeTruthy();
    expect(view().getByRole("button", { name: "Write a message" })).toBeTruthy();
    fireEvent.pointerDown(view().getByRole("button", { name: "Hide keys" }));
    expect(view().getByRole("button", { name: "Show keys" })).toBeTruthy();
    expect(view().getByRole("button", { name: "Write a message" })).toBeTruthy();
    expect(document.activeElement).not.toBe(terminal().textarea);
  });

  it("follows the keyboard in direct mode", async () => {
    await openDirect();
    const before = resizes().length;
    vi.useFakeTimers();
    viewport.set(430);
    resized();
    act(() => { vi.advanceTimersByTime(500); });
    expect(resizes().slice(before)).toEqual([JSON.stringify({ type: "resize", cols: 80, rows: 43 })]);
  });

  it("lets a tap on the terminal focus xterm, which message mode does not", async () => {
    await openTerminal();
    const tap = () => { fireEvent.mouseDown(terminal().textarea.parentElement!); };
    tap();
    expect(document.activeElement).not.toBe(terminal().textarea);
    click("Write a message");
    click("Type directly");
    act(() => { terminal().textarea.blur(); });
    tap();
    expect(document.activeElement).toBe(terminal().textarea);
  });

  it("writes a key from the bar into the pane", async () => {
    await openDirect();
    fireEvent.pointerDown(view().getByRole("button", { name: "Escape" }));
    expect(written()).toEqual(["\x1b"]);
  });

  it("writes a readable clipboard as one bracketed paste", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { readText: () => Promise.resolve("one\ntwo") },
    });
    await openDirect();
    fireEvent.pointerDown(view().getByRole("button", { name: "Paste" }));
    await settle();
    expect(written()).toEqual([PASTE("one\rtwo")]);
    Reflect.deleteProperty(navigator, "clipboard");
  });
});

describe("paste in direct mode", () => {
  // jsdom has no clipboard, so the prompt asks for the text.
  const paste = async (): Promise<void> => {
    fireEvent.pointerDown(view().getByRole("button", { name: "Paste" }));
    await settle();
  };

  it("leaves the focus in the prompt it opens", async () => {
    await openDirect();
    act(() => { terminal().focus(); });
    await paste();
    expect(document.activeElement).toBe(view().getByText(/Long-press/).parentElement?.querySelector("textarea"));
  });

  it.each([["had", true], ["did not have", false]])("leaves the focus where it was when the terminal %s it", async (_, had) => {
    await openDirect();
    if (had) act(() => { terminal().focus(); });
    await paste();
    click("Cancel");
    expect(document.activeElement === terminal().textarea).toBe(had);
  });
});
