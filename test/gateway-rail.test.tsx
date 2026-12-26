// @vitest-environment jsdom
import type { GatewayStatus } from "@shared/gateway-schema";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SideRail } from "../web/src/components/SideRail";
import { api, ApiError } from "../web/src/lib/api";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const status = (over: Partial<GatewayStatus> = {}): GatewayStatus => ({
  enabled: true, env: "local", envs: [{ id: "local", label: "Local" }], name: "desk", phase: "running",
  paneId: "w1:p1", detail: "", nextAttemptAt: null, capacity: 8,
  conversations: [{ sessionId: "s1", title: "Morning check", busy: false, url: null }], ...over,
});
const OFF = { enabled: false, phase: "off" } as const;
const turnOff = (): HTMLElement => screen.getByRole("button", { name: "Turn off" });
const nameField = (): HTMLElement => screen.getByRole("textbox", { name: "Name" });

describe("SideRail gateway", () => {
  const rail = (onOpen = vi.fn()): JSX.Element => <SideRail diagnostics={null} streamDown={false} attention={{}}
    boards={[]} envs={{}} activeBoardId={null} showUnassigned={false} onOpen={onOpen} onFixIssues={vi.fn()} />;
  const button = (): HTMLElement => screen.getByRole("button", { name: /^Phone gateway/ });
  const flush = (ms = 0): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("stays closed until pressed, with no board selected", async () => {
    const get = vi.spyOn(api.gateway, "get").mockResolvedValue(status({ phase: "waiting" }));
    const onOpen = vi.fn();
    render(rail(onOpen));
    await flush();
    expect(screen.queryByText("Needs one answer")).toBe(null);
    expect(get).toHaveBeenCalledTimes(1);
    fireEvent.click(button());
    await flush();
    expect(screen.getByText("Needs one answer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(onOpen).toHaveBeenCalledWith("local", "w1:p1");
  });

  it("polls every 3 s while open and every 30 s while closed", async () => {
    const get = vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    render(rail());
    fireEvent.click(button());
    await flush();
    get.mockClear();
    await flush(6000);
    expect(get).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTitle("Collapse"));
    await flush(29_000);
    expect(get).toHaveBeenCalledTimes(2);
    await flush(1000);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("does not poll while closed and off", async () => {
    const get = vi.spyOn(api.gateway, "get").mockResolvedValue(status(OFF));
    render(rail());
    await flush(90_000);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["running", "Phone gateway: running", "bg-success"],
    ["waiting", "Phone gateway: needs one answer", "bg-warning"],
    ["not_working", "Phone gateway: not working", "bg-destructive"],
    ["starting", "Phone gateway: starting…", null],
    ["off", "Phone gateway: off", null],
  ] as const)("carries the state %s with the panel closed", async (phase, label, dot) => {
    vi.spyOn(api.gateway, "get").mockResolvedValue(status({ enabled: phase !== "off", phase }));
    render(rail());
    await flush();
    expect(button().getAttribute("aria-label")).toBe(label);
    const shown = button().querySelector("span");
    if (dot === null) expect(shown).toBe(null);
    else expect(shown?.className).toContain(dot);
  });

  it("does not call archiving \"Turning off\"", async () => {
    vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    vi.spyOn(api.gateway, "end").mockImplementation(() => new Promise(() => undefined));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Archive Morning check" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(turnOff()).toHaveProperty("disabled", true);
  });

  it("returns the focus to the row when the server refuses to archive", async () => {
    vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    vi.spyOn(api.gateway, "end").mockRejectedValue(new ApiError("no such conversation", "not_found"));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Archive Morning check" }));
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("no such conversation");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Archive Morning check" }));
  });

  it("shows the server's message when an action is refused", async () => {
    vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    const configure = vi.spyOn(api.gateway, "configure")
      .mockRejectedValue(new ApiError("herdr does not answer", "conflict"));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.click(turnOff());
    await flush(3000);
    expect(configure).toHaveBeenCalledWith({ enabled: false });
    expect(screen.getByRole("alert").textContent).toBe("herdr does not answer");
  });

  it("does not let a poll sent before an action undo its result", async () => {
    const get = vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    vi.spyOn(api.gateway, "configure").mockResolvedValue(status({ enabled: false, phase: "off" }));
    render(rail());
    fireEvent.click(button());
    await flush();
    const late: ((s: GatewayStatus) => void)[] = [];
    get.mockImplementation(() => new Promise((resolve) => { late.push(resolve); }));
    await flush(3000);
    fireEvent.click(turnOff());
    await flush();
    await act(async () => { late[0]?.(status()); await Promise.resolve(); });
    expect(screen.getByRole("button", { name: "Turn on" })).toBeTruthy();
  });

  it("keeps Turn off and Archive usable while only the name is saving", async () => {
    vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    const done: ((s: GatewayStatus) => void)[] = [];
    vi.spyOn(api.gateway, "configure").mockImplementation(() => new Promise((resolve) => { done.push(resolve); }));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.change(nameField(), { target: { value: "laptop" } });
    fireEvent.blur(nameField());
    expect(turnOff()).toHaveProperty("disabled", false);
    fireEvent.click(screen.getByRole("button", { name: "Archive Morning check" }));
    expect(screen.getByRole("button", { name: "Archive" })).toHaveProperty("disabled", false);
    fireEvent.click(turnOff());
    await act(async () => { done[0]?.(status()); await Promise.resolve(); });
    await flush();
    expect(screen.getByRole("button", { name: "Turning off…" })).toHaveProperty("disabled", true);
  });

  it("forgets an action's error when the panel is opened again", async () => {
    vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    vi.spyOn(api.gateway, "configure").mockRejectedValue(new ApiError("herdr does not answer", "conflict"));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.click(turnOff());
    await flush();
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(button());
    fireEvent.click(button());
    await flush();
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("hides the button when the server has no gateway", async () => {
    vi.spyOn(api.gateway, "get").mockRejectedValue(new ApiError("no gateway", "unavailable"));
    render(rail());
    await flush();
    expect(screen.queryByRole("button", { name: /^Phone gateway/ })).toBe(null);
  });
});
