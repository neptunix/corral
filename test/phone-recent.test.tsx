// @vitest-environment jsdom
import type { EnrichedSessionLink, EnrichedTask, RecentCard, SessionLink } from "@shared/board-schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boardFrame, boardState, card, emit, fakeBackend, fakeMatchMedia, globalState, link, stream, task,
} from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { api, ApiError } from "../web/src/lib/api";
import { PhoneApp } from "../web/src/phone/PhoneApp";
import { PhoneCard } from "../web/src/phone/PhoneCard";

vi.mock("../web/src/components/SessionModal", () => ({
  SessionModal: (p: { readonly paneId: string; readonly title: string; readonly awaitAgent: boolean }) =>
    <p data-testid="terminal">{`${p.paneId}|${p.title}|${String(p.awaitAgent)}`}</p>,
}));

beforeEach(() => {
  window.history.replaceState(null, "");
  fakeMatchMedia(true);
  vi.spyOn(api.sessions, "lastActive").mockResolvedValue({ lastActive: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const app = () => render(<StrictMode><ThemeProvider><PhoneApp /></ThemeProvider></StrictMode>);
const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };
const back = async (): Promise<void> => { await act(async () => {
  window.history.back();
  await new Promise<void>((r) => { setTimeout(r, 30); });
}); };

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
    expect(items.map((i) => within(i).getByRole("heading").textContent)).toEqual(["old first", "busy second"]);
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
  fakeBackend();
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
    expect(resume).toHaveBeenCalledWith("b1", "t1", "laptop", "p1", "sid-p1");
    await back();
    expect(screen.getByRole("button", { name: "Restoring…" })).toBeTruthy();
    expect(screen.queryByTestId("terminal")).toBeNull();
    await act(async () => { finish(RESUMED); await Promise.resolve(); });
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p9|soup|true"); });
    expect(screen.queryByText("Session ended")).toBeNull();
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
    expect(screen.queryByText("Session ended")).toBeNull();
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
    expect(confirm).not.toHaveBeenCalled();
  });

  it("closes on Back without a question when nothing changed", async () => {
    await openCard();
    await back();
    expect(screen.queryByText("Edit task")).toBeNull();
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

  it("hands over to the terminal when a session is started from the card", async () => {
    vi.spyOn(api.envs, "spawnTargets").mockResolvedValue({ spaces: [{ workspaceId: "w1", label: "app" }], repos: [] });
    vi.spyOn(api.tasks, "spawn").mockResolvedValue({ ...RESUMED, sessionId: null, idempotent: false });
    await openCard();
    fireEvent.click(screen.getByRole("tab", { name: "▶ Run Claude" }));
    const run = screen.getByRole("button", { name: "Run Claude" });
    await waitFor(() => { expect(run.hasAttribute("disabled")).toBe(false); });
    fireEvent.click(run);
    await waitFor(() => { expect(screen.getByTestId("terminal").textContent).toBe("p9|soup|true"); });
    expect(screen.queryByText("Edit task")).toBeNull();
    // The card's history entry is swapped for the terminal's asynchronously.
    await waitFor(() => { expect(window.history.state).toEqual({ corralDepth: 1 }); });
    await act(() => new Promise<void>((r) => { setTimeout(r, 30); }));
    await back();
    expect(screen.queryByTestId("terminal")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Recent" })).toBeTruthy();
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
