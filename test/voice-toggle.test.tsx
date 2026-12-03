// @vitest-environment jsdom
import type { VoiceFrame } from "@shared/voice-schema";
import { emptyVoiceFrame } from "@shared/voice-schema";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../web/src/lib/api";
import type { PlayerHandle } from "../web/src/voice/usePlayer";
import { VoiceContext } from "../web/src/voice/VoiceContext";
import { VoiceToggle, voiceDisabledReason } from "../web/src/voice/VoiceToggle";

vi.mock("../web/src/lib/api", () => ({
  api: { voice: { session: vi.fn(() => Promise.resolve({ ok: true })) } },
}));

const player: PlayerHandle = {
  unlocked: true, unlock: vi.fn(), playing: null, queue: [], skip: vi.fn(), stopAll: vi.fn(), replay: vi.fn(),
};
const frame = (over: Partial<VoiceFrame> = {}): VoiceFrame => ({ ...emptyVoiceFrame(), ...over });

function mount(f: VoiceFrame, sessionId: string | null, registryStatus: string | null = "ok", size?: "sm") {
  return render(
    <VoiceContext.Provider value={{ frame: f, player }}>
      <VoiceToggle sessionId={sessionId} registryStatus={registryStatus} {...(size === undefined ? {} : { size })} />
    </VoiceContext.Provider>,
  );
}

beforeEach(() => { vi.mocked(api.voice.session).mockClear(); });
afterEach(cleanup);

describe("voiceDisabledReason", () => {
  it("is null when the session is fine", () => {
    expect(voiceDisabledReason("s1", "ok")).toBeNull();
    expect(voiceDisabledReason("s1", null)).toBeNull();
  });
  it("explains a missing session id", () => {
    expect(voiceDisabledReason(null, "ok")).toBe("no Claude session id yet");
    expect(voiceDisabledReason(null, null)).toBe("no Claude session id yet");
  });
  it("explains a remote env without claudeConfigDirs", () => {
    expect(voiceDisabledReason("s1", "no-config-dirs")).toBe("remote env needs claudeConfigDirs");
  });
  it("puts the missing id first when both apply", () => {
    expect(voiceDisabledReason(null, "no-config-dirs")).toBe("no Claude session id yet");
  });
  it("ignores other registry statuses", () => {
    for (const s of ["no-session-ref", "not-found", "bad-schema", "read-error"]) {
      expect(voiceDisabledReason("s1", s)).toBeNull();
    }
  });
});

describe("VoiceToggle", () => {
  it("is on when the session is in frame.sessions", () => {
    mount(frame({ enabled: true, sessions: ["s1"] }), "s1");
    const b = screen.getByRole("button", { name: "Voice on" });
    expect(b.getAttribute("aria-pressed")).toBe("true");
  });
  it("is off when only another session is in frame.sessions", () => {
    mount(frame({ enabled: true, sessions: ["other"] }), "s1");
    const b = screen.getByRole("button", { name: "Voice off" });
    expect(b.getAttribute("aria-pressed")).toBe("false");
  });
  it("is dimmed, still pressed, and says master is off", () => {
    mount(frame({ enabled: false, sessions: ["s1"] }), "s1");
    const b = screen.getByRole("button", { name: "Voice on, master off" });
    expect(b.getAttribute("aria-pressed")).toBe("true");
    expect(b.className).toContain("opacity-50");
  });
  it("is not dimmed when plainly on", () => {
    mount(frame({ enabled: true, sessions: ["s1"] }), "s1");
    expect(screen.getByRole("button").className).not.toContain("opacity-50");
  });
  it("is off, not dimmed, when master is off and the session is not enabled", () => {
    mount(frame({ enabled: false, sessions: [] }), "s1");
    const b = screen.getByRole("button", { name: "Voice off" });
    expect(b.className).not.toContain("opacity-50");
  });
  it("is disabled with the reason when sessionId is null", () => {
    mount(frame({ enabled: true, sessions: ["s1"] }), null);
    const b = screen.getByRole("button", { name: /no Claude session id yet/ });
    expect(b).toHaveProperty("disabled", true);
    expect(b.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(b);
    expect(api.voice.session).not.toHaveBeenCalled();
  });
  it("is disabled with the reason for no-config-dirs", () => {
    mount(frame(), "s1", "no-config-dirs");
    const b = screen.getByRole("button", { name: /remote env needs claudeConfigDirs/ });
    expect(b).toHaveProperty("disabled", true);
    fireEvent.click(b);
    expect(api.voice.session).not.toHaveBeenCalled();
  });
  it("click on an off session enables it", () => {
    mount(frame({ enabled: true, sessions: [] }), "s1");
    fireEvent.click(screen.getByRole("button"));
    expect(api.voice.session).toHaveBeenCalledWith("s1", true);
  });
  it("click on an on session disables it", () => {
    mount(frame({ enabled: true, sessions: ["s1"] }), "s1");
    fireEvent.click(screen.getByRole("button"));
    expect(api.voice.session).toHaveBeenCalledWith("s1", false);
  });
  it("click does not reach a parent row", () => {
    const onRow = vi.fn();
    render(
      <VoiceContext.Provider value={{ frame: frame({ sessions: [] }), player }}>
        <div onClick={onRow} onPointerDown={onRow}><VoiceToggle sessionId="s1" registryStatus="ok" /></div>
      </VoiceContext.Provider>,
    );
    fireEvent.pointerDown(screen.getByRole("button"));
    fireEvent.click(screen.getByRole("button"));
    expect(onRow).not.toHaveBeenCalled();
  });
  it("shows the failure in the title when the call rejects", async () => {
    vi.mocked(api.voice.session).mockRejectedValueOnce(new Error("HTTP 500"));
    mount(frame({ sessions: [] }), "s1");
    fireEvent.click(screen.getByRole("button"));
    expect((await screen.findByTitle(/HTTP 500/)).tagName).toBe("BUTTON");
  });
  it("renders the sm size smaller than the default", () => {
    const { unmount } = mount(frame(), "s1");
    const normal = screen.getByRole("button").className;
    unmount();
    mount(frame(), "s1", "ok", "sm");
    expect(screen.getByRole("button").className).not.toBe(normal);
  });
});
