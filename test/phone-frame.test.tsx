// @vitest-environment jsdom
import type { Check } from "@shared/diagnostics-schema";
import { emptyDiagnostics } from "@shared/diagnostics-schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boardFrame, boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, row, stream, task,
} from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { PhoneApp } from "../web/src/phone/PhoneApp";

beforeEach(() => { window.history.replaceState(null, ""); fakeMatchMedia(true); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const broken: Check = {
  id: "jq-present", key: "jq-present", title: "jq is not on PATH", state: "problem", severity: "warning",
  detail: "", doc: null, scope: { kind: "global" }, class: "cheap", checkedAt: 2_000,
  startupOkLine: false, haltsStartup: false,
};
const unhealthy = { ...emptyDiagnostics(), checks: [broken], answered: ["cheap" as const] };

const app = () => render(<StrictMode><ThemeProvider><PhoneApp /></ThemeProvider></StrictMode>);
const bar = () => within(screen.getByRole("navigation", { name: "Sections" }));
const tab = (name: RegExp) => bar().getByRole("button", { name });
const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };

describe("phone frame", () => {
  it("shows Loading until data arrives, then the empty state", () => {
    fakeBackend();
    app();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("No sessions yet")).toBeNull();
    emit(globalState({ recent: [], waitingByBoard: {} }));
    expect(screen.getByText("No sessions yet")).toBeTruthy();
  });

  it("sums the waiting counts of all boards on the Recent badge", () => {
    fakeBackend();
    app();
    expect(within(tab(/Recent/)).queryByLabelText(/waiting/)).toBeNull();
    emit(globalState({ recent: [], waitingByBoard: { b1: 2, b2: 1 } }));
    expect(within(tab(/Recent/)).getByLabelText("3 waiting").textContent).toBe("3");
  });

  it("marks More red for a waiting unassigned session and amber for Health problems", () => {
    fakeBackend();
    app();
    emit(globalState({ unassigned: [row("p1")] }));
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
    emit(globalState({ unassigned: [row("p1", { status: "blocked" })] }));
    expect(screen.getByRole("button", { name: "More: unassigned waiting" })).toBeTruthy();
    emit(globalState({ diagnostics: unhealthy }));
    expect(screen.getByRole("button", { name: "More: Health problems" })).toBeTruthy();
  });

  it("never opens Health by itself, and offers Recheck without Fix issues", () => {
    fakeBackend();
    app();
    emit(globalState({ diagnostics: unhealthy }));
    expect(screen.queryByText("jq is not on PATH")).toBeNull();
    click(/^More/);
    click(/^Health/);
    expect(screen.getByText("jq is not on PATH")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recheck" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fix issues" })).toBeNull();
  });

  it("opens each More screen and Back returns to the list", async () => {
    fakeBackend();
    app();
    emit(globalState());
    click(/^More/);
    for (const [entry, proof] of [
      [/^Unassigned sessions/, "No unassigned sessions."], [/^Usage/, "No usage data yet."], [/^Settings/, "Scroll speed"],
    ] as const) {
      click(entry);
      expect(screen.getByText(proof)).toBeTruthy();
      fireEvent.click(screen.getAllByRole("button", { name: "Back" }).at(-1)!);
      await waitFor(() => { expect(screen.queryByText(proof)).toBeNull(); });
      expect(screen.getByRole("button", { name: /^Usage/ })).toBeTruthy();
    }
  });

  it("scrolls to the next waiting card when Recent is tapped on Recent", () => {
    fakeBackend();
    app();
    emit(globalState({
      recent: [
        card("b1", task("t1", "first", [link("p1", "blocked")])),
        card("b1", task("t2", "calm", [link("p2")])),
        card("b1", task("t3", "second", [link("p3", "blocked")])),
      ],
      waitingByBoard: { b1: 2 },
    }));
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { seen.push(this.querySelector("h2 button")?.getAttribute("aria-label") ?? ""); };
    for (let i = 0; i < 3; i++) fireEvent.click(tab(/Recent/));
    expect(seen).toEqual(["first", "second", "first"]);
  });

  it("follows the board of a card opened from Recent", () => {
    fakeBackend();
    app();
    emit(globalState({ recent: [card("b2", task("t1", "remote card", [link("p1")]))], waitingByBoard: {} }));
    expect(stream().url).toBe("/api/stream?view=recent");
    click("remote card");
    expect(stream().url).toBe("/api/stream?view=recent&board=b2");
  });

  it("follows the shown board on Board, for a card without sessions too", async () => {
    fakeBackend({ boards: [boardFrame("b1", "Kitchen")], states: { b1: boardState("b1", "Kitchen", [task("t1", "no sessions")]) } });
    app();
    await waitFor(() => { expect(tab(/Board/)).toBeTruthy(); });
    fireEvent.click(tab(/Board/));
    await waitFor(() => { expect(screen.getByRole("button", { name: "no sessions" })).toBeTruthy(); });
    click("no sessions");
    expect(stream().url).toBe("/api/stream?view=recent&board=b1");
    expect(screen.getByRole("heading", { level: 1, name: "no sessions" })).toBeTruthy();
  });

  it("shows a failed board list with a Retry that loads it", async () => {
    const backend = fakeBackend({ boards: null });
    app();
    fireEvent.click(tab(/Board/));
    await waitFor(() => { expect(screen.getByText(/Failed to load boards/)).toBeTruthy(); });
    backend.boards = [boardFrame("b1", "Kitchen")];
    click("Retry");
    await waitFor(() => { expect(screen.getByRole("heading", { name: "Kitchen" })).toBeTruthy(); });
  });

  it("keeps the blocked count in the tab title", () => {
    fakeBackend();
    app();
    emit(globalState({ attention: { "laptop:p1": { state: "blocked", since: 1, sessionName: null, lastLines: "", captured: true } } }));
    expect(document.title).toBe("(1) corral");
  });

  it("keeps saying the connection is lost across a screen switch, until a stream answers", () => {
    vi.useFakeTimers();
    fakeBackend({ boards: [boardFrame("b1", "Kitchen")] });
    app();
    emit(globalState({ recent: [], waitingByBoard: {} }));
    act(() => { stream().onerror?.(); vi.advanceTimersByTime(10_000); });
    expect(screen.getByRole("status")).toBeTruthy();
    click(/^More/);
    click(/^Health/);
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    act(() => { stream().onopen?.(); });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the notice immediately on a screen that opens a new stream during an outage", async () => {
    fakeBackend({ boards: [boardFrame("b1", "Kitchen")] });
    app();
    await waitFor(() => { expect(tab(/Board/)).toBeTruthy(); });
    await act(() => Promise.resolve());
    vi.useFakeTimers();
    const before = stream().url;
    act(() => { stream().onerror?.(); vi.advanceTimersByTime(10_000); });
    fireEvent.click(tab(/Board/));
    expect(stream().url).not.toBe(before);
    expect(screen.getByRole("status")).toBeTruthy();
    emit(boardState("b1", "Kitchen", []));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("marks cached data old until the new stream answers", async () => {
    fakeBackend({ boards: [boardFrame("b1", "Kitchen")] });
    app();
    emit(globalState({ recent: [], waitingByBoard: {} }));
    await waitFor(() => { expect(tab(/Board/)).toBeTruthy(); });
    await act(() => Promise.resolve());
    const main = screen.getByRole("main");
    fireEvent.click(tab(/Board/));
    fireEvent.click(tab(/Recent/));
    expect(main.getAttribute("data-stale")).toBe("true");
    emit(globalState({ recent: [], waitingByBoard: {} }));
    expect(main.getAttribute("data-stale")).toBe("false");
  });

  it("stops showing a card that left its board", async () => {
    fakeBackend({ boards: [boardFrame("b1", "Kitchen")] });
    app();
    await act(() => Promise.resolve());
    const t = { ...task("t1", "soup", [link("p1")]), description: "boil it" };
    emit(globalState({ recent: [card("b1", t)], waitingByBoard: {} }));
    click("soup");
    expect(screen.getByText("boil it")).toBeTruthy();
    emit(boardState("b1", "Kitchen", []));
    expect(screen.queryByText("boil it")).toBeNull();
    expect(screen.getByText("This card is no longer on this board.")).toBeTruthy();
  });

  it("shows Loading, not No boards, while Retry is in flight", async () => {
    fakeBackend({ boards: null });
    app();
    fireEvent.click(tab(/Board/));
    await waitFor(() => { expect(screen.getByText(/Failed to load boards/)).toBeTruthy(); });
    click("Retry");
    expect(screen.queryByText("No boards")).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  it("keeps Settings open when the space beside the card is tapped", async () => {
    fakeBackend();
    app();
    click(/^More/);
    click(/^Settings/);
    fireEvent.click(screen.getByRole("dialog", { name: "Settings" }));
    await act(() => new Promise<void>((r) => { setTimeout(r, 30); }));
    expect(screen.getByText("Scroll speed")).toBeTruthy();
    click("Done");
    await waitFor(() => { expect(screen.queryByText("Scroll speed")).toBeNull(); });
  });
});
