// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  boardFrame, boardState, card, emit, fakeBackend, globalState, link, stream, task,
} from "./fixtures/phone";
import { usePhoneData } from "../web/src/phone/use-phone-data";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

const data = (boardId: string | null = null) =>
  renderHook(({ id }: { id: string | null }) => usePhoneData(id), { initialProps: { id: boardId } });

const recentFrame = (title: string, waiting = 0) =>
  globalState({ recent: [card("b1", task("t1", title))], waitingByBoard: { b1: waiting } });

const titles = (r: ReturnType<typeof data>["result"]) => r.current.recent?.map((c) => c.task.title);

const flush = () => act(() => new Promise<void>((r) => { setTimeout(r, 0); }));

describe("usePhoneData", () => {
  it("follows view=recent, adding the board when one is named", () => {
    fakeBackend();
    const { rerender } = data();
    expect(stream().url).toBe("/api/stream?view=recent");
    rerender({ id: "b1" });
    expect(stream().url).toBe("/api/stream?view=recent&board=b1");
  });

  it("has no Recent before any data, then seeds it once from REST", async () => {
    const backend = fakeBackend({ recent: recentFrame("seeded", 2) });
    const { result, rerender } = data();
    expect(result.current.recent).toBeNull();
    await waitFor(() => { expect(titles(result)).toEqual(["seeded"]); });
    expect(result.current.waitingByBoard).toEqual({ b1: 2 });
    rerender({ id: "b1" });
    rerender({ id: null });
    await flush();
    expect(backend.calls.filter((u) => u === "/api/state?view=recent")).toHaveLength(1);
  });

  it("never lets a late seed overwrite a newer frame", async () => {
    fakeBackend({ recent: recentFrame("seed") });
    const { result } = data();
    emit(recentFrame("live"));
    await flush();
    expect(titles(result)).toEqual(["live"]);
  });

  it("keeps the earlier Recent and the notice through a board switch with the stream down", () => {
    vi.useFakeTimers();
    fakeBackend();
    const { result, rerender } = data();
    emit(recentFrame("earlier"));
    rerender({ id: "b1" });
    act(() => { stream().onerror?.(); vi.advanceTimersByTime(10_000); });
    rerender({ id: null });
    act(() => { stream().onerror?.(); vi.advanceTimersByTime(10_000); });
    expect(titles(result)).toEqual(["earlier"]);
    expect(result.current.streamDown).toBe(true);
  });

  it("shows only the board asked for", () => {
    fakeBackend();
    const { result, rerender } = data("b1");
    emit(boardState("b1", "One", [task("t1", "kept")]));
    rerender({ id: "b2" });
    expect(result.current.boardState).toBeNull();
    rerender({ id: null });
    rerender({ id: "b1" });
    expect(result.current.boardState?.tasks[0]?.title).toBe("kept");
  });

  it("drops a late seed for a board no longer shown", async () => {
    fakeBackend();
    const release = new Map<string, () => void>();
    vi.stubGlobal("fetch", (url: string) => !url.includes("board=")
      ? Promise.resolve(new Response("{}", { status: 500 }))
      : new Promise<Response>((resolve) => {
        const id = url.slice(-2);
        release.set(id, () => { resolve(new Response(JSON.stringify(boardState(id, id, [])))); });
      }));
    const { result, rerender } = data("b1");
    rerender({ id: "b2" });
    release.get("b2")?.();
    await waitFor(() => { expect(result.current.boardState?.board.id).toBe("b2"); });
    release.get("b1")?.();
    await flush();
    expect(result.current.boardState?.board.id).toBe("b2");
  });

  it("prefers a newer Recent copy over an earlier visit's board data", () => {
    fakeBackend();
    const { result, rerender } = data("b1");
    emit(boardState("b1", "One", [task("t1", "soup", [link("p1")])]));
    rerender({ id: null });
    emit(globalState({
      recent: [card("b1", task("t1", "soup", [link("p1", "blocked")])), card("b1", task("t2", "added since"))],
      waitingByBoard: {},
    }));
    rerender({ id: "b1" });
    const { tasks, current } = result.current.boardTasks("b1");
    expect(tasks.map((t) => t.title)).toEqual(["soup", "added since"]);
    expect(tasks[0]?.sessions[0]?.live?.status).toBe("blocked");
    expect(current).toBe(false);
  });

  it("speaks for a board's cards only once the current stream has answered", () => {
    fakeBackend();
    const { result, rerender } = data("b1");
    emit(boardState("b1", "One", [task("t1", "soup")]));
    expect(result.current.boardTasks("b1").current).toBe(true);
    rerender({ id: null });
    rerender({ id: "b1" });
    expect(result.current.boardTasks("b1").current).toBe(false);
    emit(boardState("b1", "One", []));
    expect(result.current.boardTasks("b1")).toEqual({ tasks: [], current: true, fresh: true });
  });

  it("seeds a board from REST and drops it when the stream says it is gone", async () => {
    fakeBackend({ states: { b1: boardState("b1", "One", [task("t1", "seeded")]) } });
    const { result } = data("b1");
    await waitFor(() => { expect(result.current.boardState?.tasks[0]?.title).toBe("seeded"); });
    emit(globalState({ waitingByBoard: {} }));
    expect(result.current.boardState).toBeNull();
  });

  it("takes global from the freshest frame", () => {
    fakeBackend();
    const { result, rerender } = data();
    emit(globalState({ envs: { old: { reachable: true } } }));
    rerender({ id: "b1" });
    emit(boardState("b1", "One", [], { envs: { new: { reachable: true } } }));
    expect(Object.keys(result.current.global?.envs ?? {})).toEqual(["new"]);
  });

  it("reports a failed board list and loads it on retry", async () => {
    const backend = fakeBackend({ boards: null });
    const { result } = data();
    await waitFor(() => { expect(result.current.boardsError).not.toBeNull(); });
    backend.boards = [boardFrame("b1", "One")];
    act(() => { result.current.refresh(); });
    await waitFor(() => { expect(result.current.boards).toHaveLength(1); });
    expect(result.current.boardsError).toBeNull();
  });
});
