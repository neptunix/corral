// @vitest-environment jsdom
import type { BoardState, EnrichedTask } from "@shared/board-schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  boardFrame, boardState, emit, fakeBackend, fakeMatchMedia, globalState, link, task, type Backend,
} from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { PhoneApp } from "../web/src/phone/PhoneApp";

beforeEach(() => { window.history.replaceState(null, ""); window.localStorage.clear(); fakeMatchMedia(true); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const COLUMNS = [
  { id: "todo", label: "Todo", type: "to-do" as const },
  { id: "doing", label: "Doing", type: "in-progress" as const },
  { id: "done", label: "Done", type: "closed" as const },
];

function kitchen(tasks: EnrichedTask[], columns = COLUMNS): BoardState {
  const state = boardState("b1", "Kitchen", tasks);
  return { ...state, board: { ...state.board, columns } };
}

const TASKS: EnrichedTask[] = [
  { ...task("t1", "chop"), status: "todo" },
  { ...task("t2", "simmer", [link("p1", "blocked")]), status: "doing", priority: "p1" },
  { ...task("t3", "plate", [link("p2", "working")]), status: "done" },
];

const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); };
const chips = () => within(screen.getByRole("group", { name: "Columns" }));
const titles = () => screen.queryAllByRole("heading", { level: 2 })
  .map((h) => h.querySelector("button")?.getAttribute("aria-label"));

async function openBoard(state: BoardState): Promise<Backend> {
  const backend = fakeBackend({ boards: [boardFrame("b1", "Kitchen"), boardFrame("b2", "Office")], states: { b1: state } });
  render(<ThemeProvider><PhoneApp /></ThemeProvider>);
  await act(() => Promise.resolve());
  fireEvent.click(within(screen.getByRole("navigation", { name: "Sections" })).getByRole("button", { name: /Board/ }));
  emit(state);
  return backend;
}

describe("Board", () => {
  it("shows one column at a time, the first in-progress one to begin with", async () => {
    await openBoard(kitchen(TASKS));
    expect(titles()).toEqual(["simmer"]);
    click(/^Todo/);
    expect(titles()).toEqual(["chop"]);
  });

  it("shows a card with an unknown status in the default column", async () => {
    await openBoard(kitchen([...TASKS, { ...task("t4", "stray"), status: "gone" }]));
    click(/^Todo/);
    expect(titles()).toEqual(["chop", "stray"]);
  });

  it("returns to the column last viewed", async () => {
    await openBoard(kitchen(TASKS));
    click(/^Done/);
    cleanup();
    await openBoard(kitchen(TASKS));
    expect(titles()).toEqual(["plate"]);
  });

  it("counts cards on the chips and marks a column with live sessions", async () => {
    await openBoard(kitchen(TASKS));
    expect(chips().getByRole("button", { name: "Todo 1" })).toBeTruthy();
    expect(chips().getByRole("button", { name: "Done 1, 1 live session · working" })).toBeTruthy();
    expect(within(chips().getByRole("button", { name: /^Todo/ })).queryByTestId("live-dot")).toBeNull();
    expect(within(chips().getByRole("button", { name: /^Done/ })).getByTestId("live-dot").className).toContain("bg-emerald");
  });

  it("shows priority on a card in place of the board name, with the latest age", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(100 * 60_000);
    await openBoard(kitchen([{ ...TASKS[1]!, updatedAt: 40 * 60, lastLogAtMs: 88 * 60_000 }]));
    const item = screen.getByRole("listitem");
    expect(within(item).getByText("P1")).toBeTruthy();
    expect(within(item).queryByText("Kitchen")).toBeNull();
    expect(within(item).getByText("12m")).toBeTruthy();
    expect(item.dataset.waiting).toBe("true");
    emit({ ...kitchen([{ ...TASKS[1]!, updatedAt: 40 * 60 }]), attention: {
      "laptop:p1": { state: "blocked", since: 95 * 60_000, sessionName: null, lastLines: "", captured: true },
    } });
    expect(within(screen.getByRole("listitem")).getByText("5m")).toBeTruthy();
  });

  it("starts a column at the top", async () => {
    await openBoard(kitchen(TASKS));
    const main = screen.getByRole("main");
    let top = 0;
    Object.defineProperty(main, "scrollTop", { get: () => top, set: (v: number) => { top = v; } });
    main.scrollTop = 200;
    fireEvent.scroll(main);
    emit(kitchen(TASKS));
    expect(top).toBe(200);
    click(/^Todo/);
    expect(top).toBe(0);
  });

  it("falls back when the remembered column vanishes while Board is open", async () => {
    await openBoard(kitchen(TASKS));
    click(/^Done/);
    emit(kitchen(TASKS.filter((t) => t.status !== "done"), COLUMNS.slice(0, 2)));
    expect(titles()).toEqual(["simmer"]);
  });

  it("scrolls the selected chip into view on opening", async () => {
    window.localStorage.setItem("corral.phone.column", JSON.stringify({ b1: "done" }));
    const lefts = new WeakMap<Element, number>();
    Object.defineProperty(HTMLElement.prototype, "scrollLeft", {
      configurable: true, get(this: Element) { return lefts.get(this) ?? 0; }, set(this: Element, v: number) { lefts.set(this, v); },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetLeft", {
      configurable: true, get(this: Element) { return this.getAttribute("aria-pressed") === "true" ? 500 : 0; },
    });
    await openBoard(kitchen(TASKS));
    expect(screen.getByRole("group", { name: "Columns" }).scrollLeft).toBe(500);
    Reflect.deleteProperty(HTMLElement.prototype, "scrollLeft");
    Reflect.deleteProperty(HTMLElement.prototype, "offsetLeft");
  });

  it("ignores the attention time of a closed link", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(100 * 60_000);
    const gone = link("p9");
    const ended = { ...gone, live: gone.live === null ? null : { ...gone.live, detached: true } };
    await openBoard(kitchen([{ ...TASKS[1]!, sessions: [ended], updatedAt: 40 * 60 }]));
    emit({ ...kitchen([{ ...TASKS[1]!, sessions: [ended], updatedAt: 40 * 60 }]), attention: {
      "laptop:p9": { state: "blocked", since: 95 * 60_000, sessionName: null, lastLines: "", captured: true },
    } });
    expect(within(screen.getByRole("listitem")).getByText("1h")).toBeTruthy();
  });

  it("lists boards with waiting badges and shows the picked one", async () => {
    const backend = await openBoard(kitchen(TASKS));
    backend.states.b2 = boardState("b2", "Office", []);
    emit({ ...kitchen(TASKS), waitingByBoard: { b2: 2 } });
    click("Kitchen");
    const office = screen.getByRole("button", { name: "Office, 2 waiting" });
    expect(within(office.closest("ul")!).getByRole("button", { name: "Kitchen" }).getAttribute("aria-current")).toBe("true");
    fireEvent.click(office);
    await waitFor(() => { expect(screen.getByRole("heading", { level: 1, name: "Office" })).toBeTruthy(); });
  });

  it("says a board has no columns", async () => {
    await openBoard(kitchen([], []));
    expect(screen.getByText("This board has no columns")).toBeTruthy();
  });

  it("moves to another board when the shown one is deleted elsewhere", async () => {
    const backend = await openBoard(kitchen(TASKS));
    backend.boards = [boardFrame("b2", "Office")];
    emit(globalState());
    await waitFor(() => { expect(screen.getByRole("heading", { level: 1, name: "Office" })).toBeTruthy(); });
  });

  it("says there are no boards once the only one is deleted", async () => {
    const backend = await openBoard(kitchen(TASKS));
    backend.boards = [];
    emit(globalState());
    await waitFor(() => { expect(screen.getByText("No boards")).toBeTruthy(); });
  });
});
