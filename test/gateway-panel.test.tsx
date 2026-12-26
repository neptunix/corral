// @vitest-environment jsdom
import type { GatewayConversation, GatewayStatus } from "@shared/gateway-schema";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NAME_MAX } from "../server/spawn.ts";
import { GatewayPanel } from "../web/src/components/GatewayPanel";

afterEach(cleanup);

const status = (over: Partial<GatewayStatus> = {}): GatewayStatus => ({
  enabled: true, env: "local", envs: [{ id: "local", label: "Local" }], name: "desk", phase: "running",
  paneId: "w1:p1", detail: "", nextAttemptAt: null, capacity: 8, conversations: [], ...over,
});
const conversation = (over: Partial<GatewayConversation> = {}): GatewayConversation => ({
  sessionId: "s1", title: "Morning check", busy: false, url: "https://claude.ai/code/session_1", ...over,
});

function panel(over: Partial<Parameters<typeof GatewayPanel>[0]> = {}): JSX.Element {
  return <GatewayPanel status={status()} pending={null} error={null} onToggle={vi.fn()} onEnv={vi.fn()}
    onName={vi.fn()} onEnd={vi.fn()} onOpenTerminal={vi.fn()} onClose={vi.fn()} {...over} />;
}
const OFF = { enabled: false, phase: "off" } as const;
const TWO_ENVS = [{ id: "local", label: "Local" }, { id: "second", label: "Second" }];
const button = (name: string): HTMLElement => screen.getByRole("button", { name });
const picker = (): HTMLSelectElement => screen.getByRole("combobox", { name: "Environment" });
const nameField = (): HTMLInputElement => screen.getByRole("textbox", { name: "Name" });

describe("GatewayPanel", () => {
  it.each([
    ["off", "Off"], ["starting", "Starting…"], ["waiting", "Needs one answer"], ["not_working", "Not working"],
  ] as const)("names the phase %s", (phase, text) => {
    render(panel({ status: status({ enabled: phase !== "off", phase }) }));
    expect(screen.getByText(text)).toBeTruthy();
  });

  it("counts conversations against the capacity while running", () => {
    render(panel({ status: status({ conversations: [conversation(), conversation({ sessionId: "s2" })] }) }));
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("· 2 of 8")).toBeTruthy();
  });

  it("opens the terminal of a waiting gateway", () => {
    const onOpenTerminal = vi.fn();
    render(panel({ status: status({ phase: "waiting" }), onOpenTerminal }));
    fireEvent.click(button("Open terminal"));
    expect(onOpenTerminal).toHaveBeenCalledWith("local", "w1:p1");
  });

  it("opens the terminal of a gateway that is not working, when it has a pane", () => {
    const onOpenTerminal = vi.fn();
    const { rerender } = render(panel({ status: status({ phase: "not_working" }), onOpenTerminal }));
    fireEvent.click(button("Open terminal"));
    expect(onOpenTerminal).toHaveBeenCalledWith("local", "w1:p1");
    rerender(panel({ status: status({ phase: "not_working", paneId: null }) }));
    expect(screen.queryByRole("button", { name: "Open terminal" })).toBe(null);
  });

  it("shows why a start is slow and when the next attempt is", () => {
    const at = new Date(2030, 0, 1, 12, 34, 56).getTime();
    render(panel({ status: status({ phase: "starting", detail: "herdr does not answer", nextAttemptAt: at }) }));
    expect(screen.getByText("herdr does not answer")).toBeTruthy();
    expect(screen.getByText(`Next attempt at ${new Date(at).toLocaleTimeString()}`)).toBeTruthy();
  });

  it("shows the next attempt when no process is alive", () => {
    const at = new Date(2030, 0, 1, 12, 34, 56).getTime();
    render(panel({ status: status({ phase: "not_working", detail: "boom", nextAttemptAt: at }) }));
    expect(screen.getByText("boom")).toBeTruthy();
    expect(screen.getByText(`Next attempt at ${new Date(at).toLocaleTimeString()}`)).toBeTruthy();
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

  it("says a sleeping computer is out of reach, only while on", () => {
    const { rerender } = render(panel());
    expect(screen.getByText("Keep this computer awake: the phone cannot reach it asleep.")).toBeTruthy();
    rerender(panel({ status: status(OFF) }));
    expect(screen.queryByText(/Keep this computer awake/)).toBe(null);
  });

  it("offers a choice between several environments only while off", () => {
    const onEnv = vi.fn();
    const { rerender } = render(panel({ status: status({ ...OFF, envs: TWO_ENVS }), onEnv }));
    expect([...picker().options].map((o) => o.textContent)).toEqual(["Local", "Second"]);
    fireEvent.change(picker(), { target: { value: "second" } });
    expect(onEnv).toHaveBeenCalledWith("second");
    rerender(panel({ status: status({ envs: TWO_ENVS, env: "second" }) }));
    expect(screen.queryByRole("combobox")).toBe(null);
    expect(screen.getByText("Second")).toBeTruthy();
  });

  it("shows a single environment as text and sends it along when none is chosen yet", () => {
    const onToggle = vi.fn();
    render(panel({ status: status({ ...OFF, env: null }), onToggle }));
    expect(screen.queryByRole("combobox")).toBe(null);
    expect(screen.getByText("Local")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBe(null);
    fireEvent.click(button("Turn on"));
    expect(onToggle).toHaveBeenCalledWith({ enabled: true, env: "local" });
  });

  it("turns off without naming an environment", () => {
    const onToggle = vi.fn();
    render(panel({ onToggle }));
    expect(screen.queryByRole("button", { name: "Turn on" })).toBe(null);
    fireEvent.click(button("Turn off"));
    expect(onToggle).toHaveBeenCalledWith({ enabled: false });
  });

  it("says what a pending request does and blocks a second one", () => {
    const { rerender } = render(panel({ pending: "off" }));
    expect(button("Turning off…")).toHaveProperty("disabled", true);
    rerender(panel({ pending: "other" }));
    expect(button("Turn off")).toHaveProperty("disabled", true);
    rerender(panel({ status: status(OFF), pending: "on" }));
    expect(button("Turning on…")).toHaveProperty("disabled", true);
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

  it("links a conversation's title to Claude when it has an address", () => {
    render(panel({ status: status({ conversations: [
      conversation(), conversation({ sessionId: "s2", title: "Second", busy: true, url: null }),
    ] }) }));
    expect(screen.getByText("Second")).toBeTruthy();
    expect(screen.getByText("idle")).toBeTruthy();
    expect(screen.getByText("busy")).toBeTruthy();
    const link = screen.getByRole("link");
    expect(link.textContent).toContain("Morning check");
    expect(link.getAttribute("href")).toBe("https://claude.ai/code/session_1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("draws idle and off as a hollow ring, busy as a solid dot", () => {
    const dot = (text: string): string => screen.getByText(text).previousElementSibling?.className ?? "";
    const { rerender } = render(panel({ status: status({ conversations: [
      conversation(), conversation({ sessionId: "s2", busy: true }),
    ] }) }));
    expect(dot("idle")).toContain("border-muted-foreground");
    expect(dot("idle")).not.toContain("bg-");
    expect(dot("busy")).toContain("bg-primary");
    rerender(panel({ status: status(OFF) }));
    expect(dot("Off")).toContain("border-muted-foreground");
    expect(dot("Off")).not.toContain("bg-");
  });

  it("lists busy conversations first and unused ones last", () => {
    render(panel({ status: status({ conversations: [
      conversation({ sessionId: "s1", title: "New conversation" }),
      conversation({ sessionId: "s2", title: "Idle" }),
      conversation({ sessionId: "s3", title: "Busy", busy: true }),
    ] }) }));
    expect(screen.getAllByRole("button", { name: /^Archive / }).map((b) => b.getAttribute("aria-label")))
      .toEqual(["Archive Busy", "Archive Idle", "Archive New conversation"]);
  });

  it("tells how to reach the gateway until a conversation is in use", () => {
    const hint = (): HTMLElement | null => screen.queryByText("On your phone: Claude app → Code → Devices → gateway.");
    const { rerender } = render(panel());
    expect(hint()).toBeTruthy();
    rerender(panel({ status: status({ conversations: [conversation({ title: "New conversation" })] }) }));
    expect(hint()).toBeTruthy();
    rerender(panel({ status: status({ conversations: [conversation()] }) }));
    expect(hint()).toBe(null);
    rerender(panel({ status: status({ phase: "starting" }) }));
    expect(hint()).toBe(null);
  });

  it("asks before archiving, with the focus on Cancel and back", () => {
    const onEnd = vi.fn();
    render(panel({ status: status({ conversations: [conversation()] }), onEnd }));
    fireEvent.click(button("Archive Morning check"));
    expect(screen.getByText("Stop and archive?")).toBeTruthy();
    expect(document.activeElement).toBe(button("Cancel"));
    // the hidden stand-in keeps the title link from widening under a double tap
    expect(screen.getByText("Archive", { selector: "span" }).className).toContain("invisible");
    fireEvent.click(button("Cancel"));
    expect(screen.queryByText("Stop and archive?")).toBe(null);
    expect(document.activeElement).toBe(button("Archive Morning check"));
    expect(onEnd).not.toHaveBeenCalled();
    fireEvent.click(button("Archive Morning check"));
    fireEvent.click(button("Archive"));
    expect(onEnd.mock.calls).toEqual([["s1"]]);
  });
});
