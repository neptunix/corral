// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePhoneNav } from "../web/src/phone/use-phone-nav";

beforeEach(() => { window.history.replaceState(null, ""); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
    await waitFor(() => { expect(kinds(result)).toEqual([]); });
    expect(window.history.state).toBeNull();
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
});
