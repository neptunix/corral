// @vitest-environment jsdom
import type { EnrichedSessionLink, EnrichedTask, RecentCard, SessionLink } from "@shared/board-schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  back, boardFrame, boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, stream, task,
} from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { api, ApiError } from "../web/src/lib/api";
import { PhoneApp } from "../web/src/phone/PhoneApp";
import { PhoneCard } from "../web/src/phone/PhoneCard";

vi.mock("../web/src/phone/PhoneTerminal", () => ({
  PhoneTerminal: ({ layer: { session: s } }: { readonly layer: { readonly session: { readonly paneId: string; readonly title: string; readonly awaitAgent: boolean } } }) =>
    <p data-testid="terminal">{`${s.paneId}|${s.title}|${String(s.awaitAgent)}`}</p>,
}));

beforeEach(() => {
  window.history.replaceState(null, "");
  fakeMatchMedia(true);
  vi.spyOn(api.sessions, "lastActive").mockResolvedValue({ lastActive: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const app = () => render(<StrictMode><ThemeProvider><PhoneApp /></ThemeProvider></StrictMode>);
const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };
const closed = (paneId: string): EnrichedSessionLink => {
  const base = link(paneId);
  return { ...base, live: base.live === null ? null : { ...base.live, detached: true, status: "unknown" } };
};

function show(cards: RecentCard[], over: Parameters<typeof globalState>[0] = {}): void {
  emit(globalState({ recent: cards, waitingByBoard: {}, ...over }));
}

describe("Recent", () => {
  it("says Loading until the list arrives, then offers New only when it is empty", () => {
    fakeBackend();
    app();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New session" })).toBeNull();
    show([]);
    expect(screen.getByText("No sessions yet")).toBeTruthy();
    click("New session");
    expect(screen.getByRole("heading", { name: "New session" })).toBeTruthy();
  });

  it("keeps the server's order and shows the age, or now for a working session", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(100 * 60_000);
    fakeBackend();
    app();
    show([
      { ...card("b1", task("t1", "old first", [link("p1")])), activityAtMs: 88 * 60_000 },
      { ...card("b1", task("t2", "busy second", [link("p2", "working")])), activityAtMs: 60 * 60_000 },
    ]);
    const items = screen.getAllByRole("listitem");
    expect(items[0]!.querySelector("h2 button")?.getAttribute("aria-label")).toBe("old first");
    expect(items[1]!.querySelector("h2 button")?.getAttribute("aria-label")).toBe("busy second");
    expect(within(items[0]!).getByText("12m")).toBeTruthy();
    expect(within(items[1]!).getByText("now")).toBeTruthy();
  });

  it("outlines a card with a waiting live session and names its board", () => {
    fakeBackend();
    app();
    const ended = closed("p2");
    show([
      card("b1", task("t1", "asks", [link("p1", "blocked")])),
      card("b2", task("t2", "ended", [{ ...ended, live: { ...ended.live!, status: "blocked" } }])),
    ]);
    const [asks, over] = screen.getAllByRole("listitem");
    expect(asks!.dataset.waiting).toBe("true");
    expect(over!.dataset.waiting).toBe("false");
    expect(within(asks!).getByText("label-b1")).toBeTruthy();
  });

  it("writes the state and then the recap on a session row", () => {
    fakeBackend();
    app();
    const s = link("p1", "working");
    show([card("b1", task("t1", "soup", [{ ...s, live: { ...s.live!, recap: "writing the template" } }, closed("p2")]))]);
    expect(screen.getByText("working · writing the template")).toBeTruthy();
    expect(screen.getByText("closed")).toBeTruthy();
  });

  it("folds two closed sessions into one row that unfolds, and leaves a single one", () => {
    fakeBackend();
    app();
    show([
      card("b1", task("t1", "two", [link("p1"), closed("p2"), closed("p3")])),
      card("b1", task("t2", "one", [closed("p4")])),
    ]);
    expect(screen.getByRole("button", { name: "name-p4" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "name-p2" })).toBeNull();
    click("2 closed");
    expect(screen.getByRole("button", { name: "name-p2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "name-p3" })).toBeTruthy();
    expect(screen.queryByText("2 closed")).toBeNull();
  });

  it("puts the title button in the heading and reads out the age", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(100 * 60_000);
    fakeBackend();
    app();
    show([{ ...card("b1", task("t1", "soup", [link("p1")])), activityAtMs: 88 * 60_000 }]);
    const title = screen.getByRole("button", { name: "soup" });
    expect(title.closest("h2")).not.toBeNull();
    const said = (title.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);
    expect(said).toEqual(["label-b1", "12m"]);
  });

  it("folds closed sessions of any lineage and lists live ones flat", () => {
    fakeBackend();
    app();
    const child = { ...link("p2"), spawnedBy: { sessionId: "sid-p1", env: "laptop", paneId: "p1" } };
    const closedChild = { ...closed("p3"), spawnedBy: { sessionId: "sid-p1", env: "laptop", paneId: "p1" } };
    show([card("b1", task("t1", "soup", [link("p1"), closedChild, child, closed("p4")]))]);
    const rows = () => screen.getAllByRole("button", { name: /^name-/ }).map((b) => b.getAttribute("aria-label"));
    expect(rows()).toEqual(["name-p1", "name-p2"]);
    expect(screen.getByRole("button", { name: "name-p2" }).closest(".border-l")).toBeNull();
    click("2 closed");
    expect(rows()).toEqual(["name-p1", "name-p2", "name-p3", "name-p4"]);
  });

  it("shows one row for two links to one session, keeping the first", () => {
    fakeBackend();
    app();
    const twin = { ...link("p1"), name: "second copy" };
    show([card("b1", task("t1", "soup", [link("p1"), twin]))]);
    expect(screen.getByRole("button", { name: "name-p1" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "second copy" })).toBeNull();
  });

  it("stays unfolded when a new frame arrives", () => {
    fakeBackend();
    app();
    const two = [card("b1", task("t1", "soup", [closed("p2"), closed("p3")]))];
    show(two);
    click("2 closed");
    show(two);
    expect(screen.getByRole("button", { name: "name-p3" })).toBeTruthy();
  });

  it("keeps a scroll position per screen", () => {
    fakeBackend();
    app();
    show([card("b1", task("t1", "soup", [link("p1")]))]);
    const main = screen.getByRole("main");
    let top = 0;
    Object.defineProperty(main, "scrollTop", { get: () => top, set: (v: number) => { top = v; } });
    main.scrollTop = 120;
    fireEvent.scroll(main);
    const bar = within(screen.getByRole("navigation", { name: "Sections" }));
    fireEvent.click(bar.getByRole("button", { name: /Board/ }));
    expect(top).toBe(0);
    fireEvent.click(bar.getByRole("button", { name: /Recent/ }));
    expect(top).toBe(120);
  });

  it("opens a live row as a terminal on the card's board", () => {
    fakeBackend();
    app();
    show([card("b2", task("t1", "soup", [link("p1")]))]);
    click("name-p1");
    expect(screen.getByTestId("terminal").textContent).toBe("p1|soup|false");
    expect(stream().url).toBe("/api/stream?view=recent&board=b2");
  });

  it("hands the terminal layer the board, task and session id", () => {
    const onPush = vi.fn();
    render(<PhoneCard boardId="b2" task={task("t1", "soup", [link("p1")])} meta={null} atMs={0} envs={{}} onPush={onPush} />);
    click("name-p1");
    expect(onPush).toHaveBeenCalledWith({ kind: "session", session: {
      env: "laptop", paneId: "p1", sessionId: "sid-p1", boardId: "b2", taskId: "t1", title: "soup", awaitAgent: false,
    } });
  });

  it("marks a finished, unseen session", () => {
    fakeBackend();
    app();
    show([card("b1", task("t1", "soup", [link("p1")]))], {
      attention: { "laptop:p1": { state: "finished", since: 1, sessionName: null, lastLines: "", captured: true } },
    });
    expect(screen.getByTitle("Finished — not opened yet")).toBeTruthy();
    expect(screen.queryByLabelText(/waiting/)).toBeNull();
  });
});

const RESUMED: SessionLink = {
  env: "laptop", paneId: "p9", tabId: "t", tabLabel: "tab", workspaceId: "w", workspaceLabel: "app",
  name: "name-p9", cwdSnapshot: "/repo", sessionId: "sid-p1",
};

function openRestore(): void {
  fakeBackend({ states: { b1: boardState("b1", "Kitchen", [task("t1", "soup", [closed("p1")])]) } });
  app();
  show([card("b1", task("t1", "soup", [closed("p1")]))]);
  click("name-p1");
  expect(screen.getByText("Session ended")).toBeTruthy();
}

describe("Restore on a phone", () => {
  it("stays open and busy until the restore succeeds, then opens the terminal", async () => {
    let finish = (_: SessionLink): void => undefined;
    const resume = vi.spyOn(api.tasks, "resume").mockReturnValue(new Promise((r) => { finish = r; }));
    openRestore();
    click("Restore");
    await waitFor(() => { expect(resume).toHaveBeenCalled(); });
    expect(resume).toHaveBeenCalledWith("b1", "t1", "laptop", "p1", "sid-p1");
    await back();
    expect(screen.getByRole("button", { name: "Restoring…" })).toBeTruthy();
    expect(screen.queryByTestId("terminal")).toBeNull();
    // The refused Back is still being undone.
    await waitFor(() => { expect(window.history.state).toEqual({ corralDepth: 1 }); });
    const moved = vi.spyOn(window.history, "go");
    const pushed = vi.spyOn(window.history, "pushState");
    await act(async () => { finish(RESUMED); await Promise.resolve(); });
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p9|soup|true"); });
    expect(screen.queryByText("Session ended")).toBeNull();
    expect([moved.mock.calls, pushed.mock.calls]).toEqual([[], []]);
  });

  it("keeps a refusal on screen with Retry", async () => {
    vi.spyOn(api.tasks, "resume").mockRejectedValue(new ApiError("env is unreachable", null));
    openRestore();
    click("Restore");
    expect((await screen.findByRole("alert")).textContent).toBe("env is unreachable");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("closes on Back before a restore starts", async () => {
    openRestore();
    await back();
    await waitFor(() => { expect(screen.queryByText("Session ended")).toBeNull(); });
  });
});

const soup = (): EnrichedTask => ({ ...task("t1", "soup", [link("p1")]), description: "boil it" });

async function openCard(): Promise<void> {
  fakeBackend({ boards: [boardFrame("b1", "Kitchen")] });
  app();
  await act(() => Promise.resolve());
  show([card("b1", soup())]);
  click("soup");
  await screen.findByText("Edit task");
}
const retitle = (): void => { fireEvent.change(screen.getByDisplayValue("soup"), { target: { value: "stew" } }); };

describe("card on a phone", () => {
  it("opens from the title as the task dialog", async () => {
    await openCard();
    expect(screen.getByDisplayValue("boil it")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "▶ Run Claude" })).toBeTruthy();
  });

  it("asks before Back discards an edit, without window.confirm", async () => {
    const confirm = vi.spyOn(window, "confirm");
    await openCard();
    retitle();
    await back();
    expect(screen.getByRole("alertdialog", { name: "Discard changes?" })).toBeTruthy();
    click("Keep editing");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByDisplayValue("stew")).toBeTruthy();
    click("Back");
    click("Discard");
    await waitFor(() => { expect(screen.queryByText("Edit task")).toBeNull(); });
    // Its history entry goes later, and must not land in the next test.
    await waitFor(() => { expect(window.history.state).toBeNull(); });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("closes on Back without a question when nothing changed", async () => {
    await openCard();
    await back();
    await waitFor(() => { expect(screen.queryByText("Edit task")).toBeNull(); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("refuses Back while saving, then closes without a question", async () => {
    let finish = (): void => undefined;
    vi.spyOn(api.tasks, "update").mockReturnValue(new Promise((r) => { finish = () => { r(soup()); }; }));
    await openCard();
    retitle();
    click("Save");
    await back();
    click("Back");
    expect(screen.getByText("Edit task")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () => { finish(); await Promise.resolve(); });
    await waitFor(() => { expect(screen.queryByText("Edit task")).toBeNull(); });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("hands over to the terminal without a new history entry when a session is started from the card", async () => {
    vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "app" }], repos: [] });
    vi.spyOn(api.tasks, "spawn").mockResolvedValue({ ...RESUMED, sessionId: null, idempotent: false });
    await openCard();
    fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
    const run = screen.getByRole("button", { name: "Run Claude" });
    await waitFor(() => { expect(run.hasAttribute("disabled")).toBe(false); });
    const moved = vi.spyOn(window.history, "go");
    const pushed = vi.spyOn(window.history, "pushState");
    fireEvent.click(run);
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p9|soup|true"); });
    expect(screen.queryByText("Edit task")).toBeNull();
    expect([moved.mock.calls, pushed.mock.calls]).toEqual([[], []]);
    await back();
    await waitFor(() => { expect(screen.queryByTestId("terminal")).toBeNull(); });
    expect(screen.getByRole("heading", { level: 1, name: "Recent" })).toBeTruthy();
  });

  it("keeps the card under the terminal while the closed-column question is open", async () => {
    vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "app" }], repos: [] });
    vi.spyOn(api.tasks, "spawn").mockResolvedValue({ ...RESUMED, sessionId: null, idempotent: false });
    vi.spyOn(api.tasks, "update").mockResolvedValue({ ...soup(), sessions: [] });
    const kitchen = boardFrame("b1", "Kitchen");
    fakeBackend({ boards: [{ ...kitchen, columns: [...kitchen.columns, { id: "done", label: "Done", type: "closed" }] }] });
    app();
    await act(() => Promise.resolve());
    show([card("b1", soup())]);
    click("soup");
    await screen.findByText("Edit task");
    fireEvent.change(screen.getByDisplayValue("Todo"), { target: { value: "done" } });
    fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
    const run = screen.getByRole("button", { name: "Run Claude" });
    await waitFor(() => { expect(run.hasAttribute("disabled")).toBe(false); });
    fireEvent.click(run);
    await screen.findByTestId("terminal");
    await waitFor(() => { expect(window.history.state).toEqual({ corralDepth: 2 }); });
    await back();
    await waitFor(() => { expect(screen.queryByTestId("terminal")).toBeNull(); });
    expect(screen.getByText("Move to Done?")).toBeTruthy();
  });

  it("says so when the card left its board", async () => {
    await openCard();
    emit(boardState("b1", "Kitchen", []));
    expect(screen.getByText("This card is no longer on this board.")).toBeTruthy();
    expect(screen.queryByText("Edit task")).toBeNull();
    click("Back");
    await waitFor(() => { expect(screen.queryByText("This card is no longer on this board.")).toBeNull(); });
  });
});

describe("closed-column move on a phone", () => {
  it.each(["Move only", "Move and close 1 session"])("closes the card layer after %s", async (answer) => {
    vi.spyOn(api.tasks, "update").mockResolvedValue({ ...soup(), sessions: [] });
    const end = vi.spyOn(api.tasks, "close").mockResolvedValue({ ok: true });
    const kitchen = boardFrame("b1", "Kitchen");
    fakeBackend({ boards: [{ ...kitchen, columns: [...kitchen.columns, { id: "done", label: "Done", type: "closed" }] }] });
    app();
    await act(() => Promise.resolve());
    show([card("b1", soup())]);
    click("soup");
    await screen.findByText("Edit task");

    fireEvent.change(screen.getByDisplayValue("Todo"), { target: { value: "done" } });
    click("Save");
    fireEvent.click(await screen.findByRole("button", { name: answer }));

    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    await waitFor(() => { expect(window.history.state).toEqual(null); });
    expect(screen.queryByText("Edit task")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Recent" })).toBeTruthy();
    expect(end).toHaveBeenCalledTimes(answer === "Move only" ? 0 : 1);
  });
});
