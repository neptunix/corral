// @vitest-environment jsdom
import type { BoardState, EnrichedSessionLink, EnrichedTask, SessionLink } from "@shared/board-schema";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boardFrame, boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, task, type Backend,
} from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { api, ApiError } from "../web/src/lib/api";
import { PhoneApp } from "../web/src/phone/PhoneApp";
import * as phoneNav from "../web/src/phone/use-phone-nav";

vi.mock("../web/src/components/SessionModal", () => ({
  SessionModal: (p: { readonly paneId: string; readonly awaitAgent: boolean; readonly onClose: () => void }) =>
    <p data-testid="terminal">{`${p.paneId}|${String(p.awaitAgent)}`}</p>,
}));

const actualNav = phoneNav.usePhoneNav;

beforeEach(() => {
  window.history.replaceState(null, "");
  fakeMatchMedia(true);
  vi.spyOn(api.sessions, "lastActive").mockResolvedValue({ lastActive: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };
const tick = () => act(() => new Promise<void>((r) => { setTimeout(r, 30); }));
const GONE = "This card is no longer on this board.";
const soup = (): EnrichedTask => ({ ...task("t1", "soup", [link("p1")]), description: "boil it" });

async function openCard(): Promise<Backend> {
  const backend = fakeBackend({ boards: [boardFrame("b1", "Kitchen"), boardFrame("b2", "Office")] });
  render(<StrictMode><ThemeProvider><PhoneApp /></ThemeProvider></StrictMode>);
  await act(() => Promise.resolve());
  emit(globalState({ recent: [card("b1", soup())], waitingByBoard: {} }));
  click("soup");
  await screen.findByText("Edit task");
  return backend;
}
const retitle = (to = "stew"): void => { fireEvent.change(screen.getByDisplayValue("soup"), { target: { value: to } }); };

describe("a card that leaves its board", () => {
  it("keeps a dirty editor, with a notice", async () => {
    await openCard();
    retitle();
    emit(boardState("b1", "Kitchen", []));
    expect(screen.getByDisplayValue("stew")).toBeTruthy();
    expect(screen.getByText(GONE)).toBeTruthy();
  });

  it("keeps the dirty editor when the whole board is deleted", async () => {
    const backend = await openCard();
    retitle();
    backend.boards = [boardFrame("b2", "Office")];
    emit(globalState());
    await tick();
    expect(screen.getByDisplayValue("stew")).toBeTruthy();
    expect(screen.getByText(GONE)).toBeTruthy();
  });
});

function deferredMove(): () => Promise<void> {
  let finish = (): void => undefined;
  vi.spyOn(api.tasks, "move").mockReturnValue(new Promise((r) => { finish = () => { r({ ok: true }); }; }));
  return async () => { await act(async () => { finish(); await Promise.resolve(); }); };
}

describe("a board move in flight", () => {
  it("cannot be dismissed by Cancel or Escape, and closes the card once", async () => {
    const finish = deferredMove();
    vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "app" }], repos: [] });
    await openCard();
    retitle();
    fireEvent.change(screen.getByDisplayValue("Kitchen"), { target: { value: "b2" } });
    click("Move");
    expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
    const locked = (name: string): boolean => screen.getByRole("button", { name }).hasAttribute("disabled");
    expect(locked("Delete task")).toBe(true);
    expect(locked("Save")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
    await act(() => Promise.resolve());
    expect(locked("Run Claude")).toBe(true);
    expect(locked("Run in background")).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "Task" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByText("Edit task")).toBeTruthy();
    await finish();
    await waitFor(() => { expect(screen.queryByText("Edit task")).toBeNull(); });
    expect(screen.getByRole("heading", { level: 1, name: "Recent" })).toBeTruthy();
  });
});

const SPAWNED: SessionLink & { idempotent: boolean } = {
  env: "laptop", paneId: "p9", tabId: "t", tabLabel: "tab", workspaceId: "w", workspaceLabel: "app",
  name: "name-p9", cwdSnapshot: "/repo", sessionId: "sid-new", idempotent: false,
};

describe("a session started from the card", () => {
  it("opens under the session id of the spawn reply", async () => {
    vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "app" }], repos: [] });
    vi.spyOn(api.tasks, "spawn").mockResolvedValue(SPAWNED);
    const push = vi.fn();
    const spy = vi.spyOn(phoneNav, "usePhoneNav");
    const real = spy.getMockImplementation() ?? actualNav;
    spy.mockImplementation(() => {
      const nav = real();
      return { ...nav, push: (layer) => { push(layer); nav.push(layer); } };
    });
    await openCard();
    fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
    const run = screen.getByRole("button", { name: "Run Claude" });
    await waitFor(() => { expect(run.hasAttribute("disabled")).toBe(false); });
    fireEvent.click(run);
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p9|true"); });
    expect(push).toHaveBeenLastCalledWith({ kind: "session", session: expect.objectContaining({ sessionId: "sid-new" }) });
  });
});

const ended = (paneId: string): EnrichedSessionLink => {
  const base = link(paneId);
  return { ...base, live: base.live === null ? null : { ...base.live, detached: true, status: "unknown" } };
};
const revived = (): EnrichedSessionLink => ({ ...link("p7"), sessionId: "sid-p1" });
const stateWith = (s: EnrichedSessionLink): BoardState => boardState("b1", "Kitchen", [task("t1", "soup", [s])]);

function openRestore(state: BoardState | null): Backend {
  const backend = fakeBackend({ states: state === null ? {} : { b1: state } });
  render(<ThemeProvider><PhoneApp /></ThemeProvider>);
  emit(globalState({ recent: [card("b1", task("t1", "soup", [ended("p1")]))], waitingByBoard: {} }));
  click("name-p1");
  return backend;
}
const boardReads = (b: Backend): number => b.calls.filter((c) => c === "/api/state?board=b1").length;

describe("Restore never starts a session twice", () => {
  it("opens the live link with that session id instead of resuming", async () => {
    const resume = vi.spyOn(api.tasks, "resume");
    openRestore(stateWith(revived()));
    click("Restore");
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p7|true"); });
    expect(resume).not.toHaveBeenCalled();
  });

  it("looks again on Retry, after a resume whose reply was lost", async () => {
    const resume = vi.spyOn(api.tasks, "resume").mockRejectedValue(new ApiError("network error", null));
    const backend = openRestore(stateWith(ended("p1")));
    click("Restore");
    await screen.findByRole("alert");
    backend.states.b1 = stateWith(revived());
    click("Retry");
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p7|true"); });
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("opens the new pane on a quick Retry, before the poll shows it live", async () => {
    const resume = vi.spyOn(api.tasks, "resume").mockRejectedValue(new ApiError("network error", null));
    const backend = openRestore(stateWith(ended("p1")));
    click("Restore");
    await screen.findByRole("alert");
    backend.states.b1 = stateWith({ ...ended("p7"), sessionId: "sid-p1" });
    click("Retry");
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p7|true"); });
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it("attaches at once to a session live in the same pane", async () => {
    const resume = vi.spyOn(api.tasks, "resume");
    openRestore(stateWith(link("p1")));
    click("Restore");
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p1|false"); });
    expect(resume).not.toHaveBeenCalled();
  });

  it("refreshes the list after a failure", async () => {
    vi.spyOn(api.tasks, "resume").mockRejectedValue(new ApiError("env is unreachable", null));
    const backend = openRestore(stateWith(ended("p1")));
    const lists = () => backend.calls.filter((c) => c === "/api/state?view=recent").length;
    const before = lists();
    click("Restore");
    await screen.findByRole("alert");
    expect(lists()).toBeGreaterThan(before);
  });

  it("shows the error and does not resume when the board cannot be read", async () => {
    const resume = vi.spyOn(api.tasks, "resume");
    const backend = openRestore(null);
    click("Restore");
    await screen.findByRole("alert");
    expect(boardReads(backend)).toBeGreaterThan(0);
    expect(resume).not.toHaveBeenCalled();
  });
});
