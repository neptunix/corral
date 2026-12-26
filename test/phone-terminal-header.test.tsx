// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { back, emit, fakeBackend, globalState, link, row, task } from "./fixtures/phone";
import { board, click, openTerminal, resetPhone, state, stubPhone, view } from "./fixtures/phone-terminal";
import { socket } from "./fixtures/terminal";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { api, ApiError } from "../web/src/lib/api";
import { PhoneApp } from "../web/src/phone/PhoneApp";

vi.mock("@xterm/xterm", async () => ({ Terminal: (await import("./fixtures/terminal")).FakeTerminal }));
vi.mock("@xterm/addon-fit", async () => ({ FitAddon: (await import("./fixtures/terminal")).FakeFitAddon }));

beforeEach(() => { stubPhone(); });
afterEach(resetPhone);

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

  it("keeps the card's edits when the session under it ends", async () => {
    await openTerminal();
    click("More");
    click("Open card");
    fireEvent.change(await screen.findByDisplayValue("soup"), { target: { value: "stew" } });
    vi.useFakeTimers();
    act(() => { socket().serverClose(1000); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull();
    expect(screen.queryByDisplayValue("stew")).not.toBeNull();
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
