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

  it("keeps the layer and restores the entry when the guard refuses", async () => {
    const { result } = nav();
    act(() => { result.current.push(card); });
    const guard = vi.fn(() => false);
    act(() => { result.current.setGuard(guard); });
    act(() => { window.history.back(); });
    await waitFor(() => { expect(guard).toHaveBeenCalled(); });
    expect(kinds(result)).toEqual(["card"]);
    expect(window.history.state).toEqual({ corralDepth: 1 });
    act(() => { result.current.setGuard(null); });
    act(() => { window.history.back(); });
    await waitFor(() => { expect(kinds(result)).toEqual([]); });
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

  it("rewinds entries left by an earlier page load exactly once", async () => {
    window.history.pushState({ corralDepth: 1 }, "");
    window.history.pushState({ corralDepth: 2 }, "");
    const go = vi.spyOn(window.history, "go");
    nav();
    await waitFor(() => { expect(window.history.state).toBeNull(); });
    expect(go.mock.calls).toEqual([[-2]]);
  });
});
