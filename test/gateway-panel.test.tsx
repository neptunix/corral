// @vitest-environment jsdom
import type { GatewayConversation, GatewayStatus } from "@shared/gateway-schema";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NAME_MAX } from "../server/spawn.ts";
import { GatewayPanel } from "../web/src/components/GatewayPanel";
import { SideRail } from "../web/src/components/SideRail";
import { api, ApiError } from "../web/src/lib/api";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const status = (over: Partial<GatewayStatus> = {}): GatewayStatus => ({
  enabled: true, env: "local", envs: [{ id: "local", label: "Local" }], name: "desk", phase: "running",
  paneId: "w1:p1", detail: "", nextAttemptAt: null, capacity: 8, conversations: [], ...over,
});
const conversation = (over: Partial<GatewayConversation> = {}): GatewayConversation => ({
  sessionId: "s1", title: "Morning check", busy: false, url: "https://claude.ai/code/session_1", ...over,
});

function panel(over: Partial<Parameters<typeof GatewayPanel>[0]> = {}): JSX.Element {
  return <GatewayPanel status={status()} pending={false} error={null} onToggle={vi.fn()} onEnv={vi.fn()}
    onName={vi.fn()} onEnd={vi.fn()} onOpenTerminal={vi.fn()} onClose={vi.fn()} {...over} />;
}
const toggle = (): HTMLElement => screen.getByRole("switch", { name: "Phone gateway" });
const picker = (): HTMLSelectElement => screen.getByRole("combobox", { name: "Environment" });
const nameField = (): HTMLInputElement => screen.getByRole("textbox", { name: "Name" });

describe("GatewayPanel", () => {
  it.each([
    ["off", "Off"], ["starting", "Starting"], ["waiting", "Waiting for you"], ["not_working", "Not working"],
  ] as const)("names the phase %s", (phase, text) => {
    render(panel({ status: status({ enabled: phase !== "off", phase }) }));
    expect(screen.getByText(text)).toBeTruthy();
  });

  it("counts conversations against the capacity while running", () => {
    render(panel({ status: status({ conversations: [conversation(), conversation({ sessionId: "s2" })] }) }));
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("2 of 8")).toBeTruthy();
  });

  it("opens the terminal of a waiting gateway", () => {
    const onOpenTerminal = vi.fn();
    render(panel({ status: status({ phase: "waiting" }), onOpenTerminal }));
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledWith("local", "w1:p1");
  });

  it("opens the terminal of a gateway that is not working, when it has a pane", () => {
    const onOpenTerminal = vi.fn();
    const { rerender } = render(panel({ status: status({ phase: "not_working" }), onOpenTerminal }));
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledWith("local", "w1:p1");
    rerender(panel({ status: status({ phase: "not_working", paneId: null }) }));
    expect(screen.queryByRole("button", { name: "Open terminal" })).toBe(null);
  });

  it("shows why a start is slow and when the next attempt is", () => {
    const at = new Date(2030, 0, 1, 12, 34, 56).getTime();
    render(panel({ status: status({ phase: "starting", detail: "herdr does not answer", nextAttemptAt: at }) }));
    expect(screen.getByText("herdr does not answer")).toBeTruthy();
    expect(screen.getByText(`Next attempt at ${new Date(at).toLocaleTimeString()}.`)).toBeTruthy();
  });

  it("shows the next attempt when no process is alive", () => {
    const at = new Date(2030, 0, 1, 12, 34, 56).getTime();
    render(panel({ status: status({ phase: "not_working", detail: "boom", nextAttemptAt: at }) }));
    expect(screen.getByText("boom")).toBeTruthy();
    expect(screen.getByText(`Next attempt at ${new Date(at).toLocaleTimeString()}.`)).toBeTruthy();
    expect(screen.queryByText(/turn it off and on/i)).toBe(null);
  });

  it("asks for a restart when nothing will retry", () => {
    render(panel({ status: status({ phase: "not_working", detail: "odd screen" }) }));
    expect(screen.getByText("odd screen")).toBeTruthy();
    expect(screen.getByText(/turn it off and on/i)).toBeTruthy();
    expect(screen.queryByText(/Next attempt/)).toBe(null);
  });

  it("shows a refused action's reason", () => {
    render(panel({ error: "still starting, try again in a minute" }));
    expect(screen.getByRole("alert").textContent).toBe("still starting, try again in a minute");
  });

  it("says a sleeping computer is out of reach", () => {
    render(panel());
    expect(screen.getByText("The phone cannot reach a sleeping computer.")).toBeTruthy();
  });

  it("locks the environment picker while the gateway is on", () => {
    const { rerender } = render(panel());
    expect(picker().disabled).toBe(true);
    rerender(panel({ status: status({ enabled: false, phase: "off" }) }));
    expect(picker().disabled).toBe(false);
    expect([...picker().options].map((o) => o.textContent)).toEqual(["Local"]);
  });

  it("sends the first environment along when none is chosen yet", () => {
    const onToggle = vi.fn();
    render(panel({ status: status({ enabled: false, phase: "off", env: null }), onToggle }));
    expect(picker().value).toBe("local");
    fireEvent.click(toggle());
    expect(onToggle).toHaveBeenCalledWith({ enabled: true, env: "local" });
  });

  it("turns off without naming an environment", () => {
    const onToggle = vi.fn();
    render(panel({ onToggle }));
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle());
    expect(onToggle).toHaveBeenCalledWith({ enabled: false });
  });

  it("disables the switch while a request is pending", () => {
    render(panel({ pending: true }));
    expect(toggle()).toHaveProperty("disabled", true);
  });

  it("limits the name to what the server takes", () => {
    render(panel());
    expect(nameField().maxLength).toBe(NAME_MAX);
  });

  it("saves a changed name on blur and on Enter, and nothing else", () => {
    const onName = vi.fn();
    render(panel({ onName }));
    fireEvent.blur(nameField());
    fireEvent.change(nameField(), { target: { value: "  " } });
    fireEvent.blur(nameField());
    expect(onName).not.toHaveBeenCalled();
    fireEvent.change(nameField(), { target: { value: "laptop" } });
    fireEvent.blur(nameField());
    fireEvent.change(nameField(), { target: { value: "tower" } });
    nameField().focus();
    fireEvent.keyDown(nameField(), { key: "Enter" });
    expect(onName.mock.calls).toEqual([["laptop"], ["tower"]]);
  });

  it("shows a conversation with its title, state and link", () => {
    render(panel({ status: status({ conversations: [
      conversation(), conversation({ sessionId: "s2", title: "Second", busy: true, url: null }),
    ] }) }));
    expect(screen.getByText("Morning check")).toBeTruthy();
    expect(screen.getByText("idle")).toBeTruthy();
    expect(screen.getByText("busy")).toBeTruthy();
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://claude.ai/code/session_1");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("asks before ending a conversation", () => {
    const onEnd = vi.fn();
    render(panel({ status: status({ conversations: [conversation()] }), onEnd }));
    const end = (): HTMLElement => screen.getByRole("button", { name: "End and archive" });
    fireEvent.click(end());
    expect(screen.getByText("The conversation will stop and move to the archive.")).toBeTruthy();
    expect(onEnd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/will stop/)).toBe(null);
    fireEvent.click(end());
    fireEvent.click(end());
    expect(onEnd.mock.calls).toEqual([["s1"]]);
  });
});

describe("SideRail gateway", () => {
  const rail = (onOpen = vi.fn()): JSX.Element => <SideRail diagnostics={null} streamDown={false} attention={{}}
    boards={[]} envs={{}} activeBoardId={null} showUnassigned={false} onOpen={onOpen} onFixIssues={vi.fn()} />;
  const button = (): HTMLElement => screen.getByRole("button", { name: "Phone gateway" });
  const flush = (ms = 0): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("stays closed until pressed, with no board selected", async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(api.gateway, "get").mockResolvedValue(status({ phase: "waiting" }));
    const onOpen = vi.fn();
    render(rail(onOpen));
    await flush(10_000);
    expect(screen.queryByText("Waiting for you")).toBe(null);
    expect(get).toHaveBeenCalledTimes(1);
    fireEvent.click(button());
    await flush();
    expect(screen.getByText("Waiting for you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
    expect(onOpen).toHaveBeenCalledWith("local", "w1:p1");
  });

  it("polls every 3 s only while the panel is open", async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    render(rail());
    fireEvent.click(button());
    await flush();
    get.mockClear();
    await flush(6000);
    expect(get).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTitle("Collapse"));
    await flush(9000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("shows the server's message when an action is refused", async () => {
    vi.useFakeTimers();
    vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    const configure = vi.spyOn(api.gateway, "configure")
      .mockRejectedValue(new ApiError("herdr does not answer", "conflict"));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.click(toggle());
    await flush(3000);
    expect(configure).toHaveBeenCalledWith({ enabled: false });
    expect(screen.getByRole("alert").textContent).toBe("herdr does not answer");
  });

  it("does not let a poll sent before an action undo its result", async () => {
    vi.useFakeTimers();
    const get = vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    vi.spyOn(api.gateway, "configure").mockResolvedValue(status({ enabled: false, phase: "off" }));
    render(rail());
    fireEvent.click(button());
    await flush();
    const late: ((s: GatewayStatus) => void)[] = [];
    get.mockImplementation(() => new Promise((resolve) => { late.push(resolve); }));
    await flush(3000);
    fireEvent.click(toggle());
    await flush();
    await act(async () => { late[0]?.(status()); await Promise.resolve(); });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("keeps the switch and End usable while only the name is saving", async () => {
    vi.useFakeTimers();
    vi.spyOn(api.gateway, "get").mockResolvedValue(status({ conversations: [conversation()] }));
    const done: ((s: GatewayStatus) => void)[] = [];
    vi.spyOn(api.gateway, "configure").mockImplementation(() => new Promise((resolve) => { done.push(resolve); }));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.change(nameField(), { target: { value: "laptop" } });
    fireEvent.blur(nameField());
    expect(toggle()).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "End and archive" })).toHaveProperty("disabled", false);
    fireEvent.click(toggle());
    await act(async () => { done[0]?.(status()); await Promise.resolve(); });
    await flush();
    expect(toggle()).toHaveProperty("disabled", true);
  });

  it("forgets an action's error when the panel is opened again", async () => {
    vi.useFakeTimers();
    vi.spyOn(api.gateway, "get").mockResolvedValue(status());
    vi.spyOn(api.gateway, "configure").mockRejectedValue(new ApiError("herdr does not answer", "conflict"));
    render(rail());
    fireEvent.click(button());
    await flush();
    fireEvent.click(toggle());
    await flush();
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(button());
    fireEvent.click(button());
    await flush();
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("hides the button when the server has no gateway", async () => {
    vi.useFakeTimers();
    vi.spyOn(api.gateway, "get").mockRejectedValue(new ApiError("no gateway", "unavailable"));
    render(rail());
    await flush();
    expect(screen.queryByRole("button", { name: "Phone gateway" })).toBe(null);
  });
});
