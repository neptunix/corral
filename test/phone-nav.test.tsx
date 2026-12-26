// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePhoneNav } from "../web/src/phone/use-phone-nav";

beforeEach(() => { window.history.replaceState(null, ""); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const nav = () => renderHook(() => usePhoneNav(), { wrapper: StrictMode });
const settle = () => act(() => new Promise<void>((r) => { setTimeout(r, 30); }));
const card = { kind: "card", boardId: "b1", taskId: "t1" } as const;
const kinds = (r: ReturnType<typeof nav>["result"]) => r.current.layers.map((l) => l.kind);

describe("usePhoneNav", () => {
  it("opens on Recent and closes only the top layer on Back", async () => {
    const { result } = nav();
    expect(result.current.screen).toBe("recent");
    act(() => { result.current.push(card); });
    act(() => { result.current.push({ kind: "more" }); });
    act(() => { window.history.back(); });
    await waitFor(() => { expect(kinds(result)).toEqual(["card"]); });
    await settle();
    expect(kinds(result)).toEqual(["card"]);
  });

  it("pop() ends in the same state as Back", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.pop(); });
    expect(kinds(result)).toEqual([]);
    await waitFor(() => { expect(window.history.state).toBeNull(); });
  });

  it("asks the guard on pop() too", () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.setGuard(() => false); });
    act(() => { result.current.pop(); });
    expect(kinds(result)).toEqual(["card"]);
  });

  it("refuses Back twice in a row by going forward to the same entry, never pushing", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    const guard = vi.fn(() => false);
    act(() => { result.current.setGuard(guard); });
    const pushed = vi.spyOn(window.history, "pushState");
    for (const calls of [1, 2]) {
      act(() => { window.history.back(); });
      await settle();
      expect(guard).toHaveBeenCalledTimes(calls);
      expect(window.history.state).toEqual({ corralDepth: 1 });
      expect(kinds(result)).toEqual(["card"]);
    }
    expect(pushed).not.toHaveBeenCalled();
    act(() => { result.current.setGuard(null); });
    act(() => { window.history.back(); });
    await waitFor(() => { expect(kinds(result)).toEqual([]); });
  });

  it("applies a push made in the same tick as a pop after the pop lands", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.pop(); result.current.push({ kind: "more" }); });
    await settle();
    expect(kinds(result)).toEqual(["more"]);
    expect(window.history.state).toEqual({ corralDepth: 1 });
    act(() => { window.history.back(); });
    await waitFor(() => { expect(kinds(result)).toEqual([]); });
  });

  it("counts repeated pops of one layer as one", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.push({ kind: "more" }); });
    const moved = vi.spyOn(window.history, "go");
    act(() => { result.current.pop(); result.current.pop(); });
    await settle();
    expect(moved.mock.calls).toEqual([[-1]]);
    expect(kinds(result)).toEqual(["card"]);
  });

  it("asks a guard only about its own layer, not one above it", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.setGuard(() => false); });
    act(() => { result.current.push({ kind: "more" }); });
    act(() => { window.history.back(); });
    await waitFor(() => { expect(kinds(result)).toEqual(["card"]); });
  });

  it("changing screens drops the layers and their history entries", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.push({ kind: "more" }); });
    act(() => { result.current.go("board"); });
    await waitFor(() => { expect(window.history.state).toBeNull(); });
    expect(result.current.screen).toBe("board");
    expect(kinds(result)).toEqual([]);
  });

  it("stays usable when the browser drops a traversal", () => {
    const { result } = nav();
    vi.useFakeTimers();
    vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    const lose = () => { act(() => { vi.advanceTimersByTime(5_000); }); };
    act(() => { result.current.push(card); });
    act(() => { result.current.push({ kind: "more" }); });
    act(() => { result.current.pop(); });
    expect(kinds(result)).toEqual(["card"]);
    lose();
    act(() => { result.current.pop(); });
    expect(kinds(result)).toEqual([]);
    act(() => { result.current.push({ kind: "more" }); });
    expect(kinds(result)).toEqual(["more"]);
    act(() => { result.current.go("board"); });
    expect(result.current.screen).toBe("board");
    expect(kinds(result)).toEqual([]);
    lose();
    act(() => { result.current.push(card); });
    expect(kinds(result)).toEqual(["card"]);
  });

  const refusedOnce = () => {
    const hook = nav();
    act(() => { hook.result.current.push(card); });
    const guard = vi.fn(() => true).mockReturnValueOnce(false);
    act(() => { hook.result.current.setGuard(guard); });
    const go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    return { ...hook, guard, go };
  };
  const userBack = () => { act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state: null })); }); };

  it("keeps the layer when Back is pressed again before the refused one is undone", () => {
    const { result, guard, go } = refusedOnce();
    guard.mockReset().mockReturnValue(false);
    vi.useFakeTimers();
    window.history.replaceState(null, "");
    userBack();
    userBack();
    expect(guard).toHaveBeenCalledTimes(2);
    expect(go.mock.calls).toEqual([[1], [1]]);
    expect(kinds(result)).toEqual(["card"]);
    // The forward traversal yields nothing, so the entry is pushed instead.
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(window.history.state).toEqual({ corralDepth: 1 });
  });

  it("closes the layer on pop() while the refused Back is being undone", () => {
    const { result } = refusedOnce();
    window.history.replaceState(null, "");
    userBack();
    act(() => { result.current.pop(); });
    expect(kinds(result)).toEqual([]);
  });

  it("applies pop() and go() made in the same tick", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.push({ kind: "more" }); });
    act(() => { result.current.pop(); result.current.go("board"); });
    expect(result.current.screen).toBe("board");
    expect(kinds(result)).toEqual([]);
    await waitFor(() => { expect(window.history.state).toBeNull(); });
  });

  it("does not reopen a closed layer on Forward", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { window.history.back(); });
    await waitFor(() => { expect(kinds(result)).toEqual([]); });
    act(() => { window.history.forward(); });
    await settle();
    expect(kinds(result)).toEqual([]);
    expect(window.history.state).toBeNull();
  });

  it("keeps a push made right after a screen change", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    act(() => { result.current.go("board"); result.current.push({ kind: "more" }); });
    await settle();
    expect(kinds(result)).toEqual(["more"]);
    expect(window.history.state).toEqual({ corralDepth: 1 });
  });

  it("rewinds entries left by an earlier page load exactly once", async () => {
    window.history.pushState({ corralDepth: 1 }, "");
    window.history.pushState({ corralDepth: 2 }, "");
    const go = vi.spyOn(window.history, "go");
    nav();
    await waitFor(() => { expect(window.history.state).toBeNull(); });
    expect(go.mock.calls).toEqual([[-2]]);
  });

  it("takes a popstate that arrives after its timeout as its own, once", () => {
    const { result } = nav();
    vi.useFakeTimers();
    act(() => { result.current.push(card); });
    vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    act(() => { result.current.pop(); });
    act(() => { vi.advanceTimersByTime(5_000); });
    act(() => { result.current.push({ kind: "more" }); });
    const late = () => { act(() => {
      window.history.replaceState(null, "");
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    }); };
    late();
    expect(kinds(result)).toEqual(["more"]);
    expect(window.history.state).toEqual({ corralDepth: 1 });
    late();
    expect(kinds(result)).toEqual([]);
  });

  it("forgets an expired traversal, so a much later Back counts", () => {
    const { result } = nav();
    vi.useFakeTimers();
    act(() => { result.current.push(card); });
    vi.spyOn(window.history, "go").mockImplementation(() => undefined);
    act(() => { result.current.pop(); });
    act(() => { vi.advanceTimersByTime(20_000); });
    act(() => { result.current.push({ kind: "more" }); });
    act(() => {
      window.history.replaceState(null, "");
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    });
    expect(kinds(result)).toEqual([]);
  });
});
