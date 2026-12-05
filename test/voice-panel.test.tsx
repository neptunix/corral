// @vitest-environment jsdom
import type { VoiceEntryMeta, VoiceFrame } from "@shared/voice-schema";
import { emptyVoiceFrame } from "@shared/voice-schema";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SideRail } from "../web/src/components/SideRail";
import { api } from "../web/src/lib/api";
import type { PlayerHandle } from "../web/src/voice/usePlayer";
import { VoiceContext } from "../web/src/voice/VoiceContext";
import { VoicePanel } from "../web/src/voice/VoicePanel";

vi.mock("../web/src/lib/api", () => ({
  api: {
    voice: {
      master: vi.fn(() => Promise.resolve({ ok: true })),
      mode: vi.fn(() => Promise.resolve({ ok: true })),
    },
  },
}));

const entry = (id: string, over: Partial<VoiceEntryMeta> = {}): VoiceEntryMeta => ({
  id, sessionId: "s1", name: `name-${id}`, kind: "finished", state: "ready", hasAudio: true, note: null, createdAt: 1, ...over,
});
const frame = (over: Partial<VoiceFrame> = {}): VoiceFrame => ({ ...emptyVoiceFrame(), ...over });
const spies = { unlock: vi.fn(), skip: vi.fn(), stopAll: vi.fn(), replay: vi.fn() };
const mkPlayer = (over: Partial<PlayerHandle> = {}): PlayerHandle => ({
  unlocked: true, playing: null, queue: [],
  unlock: () => { spies.unlock(); }, skip: () => { spies.skip(); }, stopAll: () => { spies.stopAll(); },
  replay: (id) => { spies.replay(id); }, ...over,
});

function mount(f: VoiceFrame, p: PlayerHandle = mkPlayer(), onClose: () => void = vi.fn()) {
  return render(
    <VoiceContext.Provider value={{ frame: f, player: p }}><VoicePanel onClose={onClose} /></VoiceContext.Provider>,
  );
}

beforeEach(() => {
  vi.mocked(api.voice.master).mockClear();
  vi.mocked(api.voice.mode).mockClear();
  for (const f of Object.values(spies)) f.mockClear();
});
afterEach(cleanup);

const summaryOption = (): HTMLOptionElement => screen.getByRole<HTMLOptionElement>("option", { name: /summary/i });

describe("VoicePanel master + mode", () => {
  it("master switch reflects frame.enabled and posts the inverse", () => {
    mount(frame({ enabled: true }));
    const sw = screen.getByRole("switch", { name: /master/i });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(api.voice.master).toHaveBeenCalledWith(false);
  });
  it("master switch is off and turns on", () => {
    mount(frame({ enabled: false }));
    const sw = screen.getByRole("switch", { name: /master/i });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(api.voice.master).toHaveBeenCalledWith(true);
  });
  it("disables the summary option and says why when there is no OpenRouter key", () => {
    mount(frame({ keys: { openrouter: false, soniox: true } }));
    expect(summaryOption().disabled).toBe(true);
    expect(summaryOption().textContent).toContain("needs OPENROUTER_API_KEY");
  });
  it("says it is speaking verbatim while summary is selected without a key", () => {
    mount(frame({ mode: "summary", keys: { openrouter: false, soniox: false } }));
    expect(summaryOption().disabled).toBe(true);
    expect(summaryOption().textContent).toContain("speaking verbatim");
  });
  it("enables the summary option when the key exists", () => {
    mount(frame({ keys: { openrouter: true, soniox: false } }));
    expect(summaryOption().disabled).toBe(false);
    expect(summaryOption().textContent).not.toContain("OPENROUTER_API_KEY");
  });
  it("shows the current mode and posts a change", () => {
    mount(frame({ mode: "summary", keys: { openrouter: true, soniox: false } }));
    const sel = screen.getByRole<HTMLSelectElement>("combobox", { name: /mode/i });
    expect(sel.value).toBe("summary");
    fireEvent.change(sel, { target: { value: "verbatim" } });
    expect(api.voice.mode).toHaveBeenCalledWith("verbatim");
  });
  it("names the provider", () => {
    const a = mount(frame({ provider: "soniox" }));
    expect(screen.getByText("voice: Soniox")).toBeTruthy();
    a.unmount();
    const b = mount(frame({ provider: "openrouter" }));
    expect(screen.getByText("voice: OpenRouter")).toBeTruthy();
    b.unmount();
    mount(frame({ provider: null }));
    expect(screen.getByText("voice: browser")).toBeTruthy();
  });
  it("close calls onClose", () => {
    const onClose = vi.fn();
    mount(frame(), mkPlayer(), onClose);
    fireEvent.click(screen.getByTitle("Collapse"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("VoicePanel unlock banner", () => {
  it("shows while a session has voice on and the player is locked", () => {
    const p = mkPlayer({ unlocked: false });
    mount(frame({ sessions: ["s1"] }), p);
    fireEvent.click(screen.getByRole("button", { name: /enable sound/i }));
    expect(spies.unlock).toHaveBeenCalledOnce();
  });
  it("is hidden once unlocked", () => {
    mount(frame({ sessions: ["s1"] }), mkPlayer({ unlocked: true }));
    expect(screen.queryByRole("button", { name: /enable sound/i })).toBeNull();
  });
  it("is hidden while no session has voice on", () => {
    mount(frame({ sessions: [] }), mkPlayer({ unlocked: false }));
    expect(screen.queryByRole("button", { name: /enable sound/i })).toBeNull();
  });
});

describe("VoicePanel playback", () => {
  it("shows now playing by name with a skip button", () => {
    const p = mkPlayer({ playing: "e1" });
    mount(frame({ entries: [entry("e1")] }), p);
    expect(screen.getByText(/now playing/i).textContent).toContain("name-e1");
    fireEvent.click(screen.getByRole("button", { name: /skip/i }));
    expect(spies.skip).toHaveBeenCalledOnce();
  });
  it("shows no skip when idle", () => {
    mount(frame());
    expect(screen.queryByRole("button", { name: /skip/i })).toBeNull();
  });
  it("lists the queue by name", () => {
    mount(frame({ entries: [entry("e1"), entry("e2")] }), mkPlayer({ queue: ["e2", "e1"] }));
    const items = within(screen.getByRole("list", { name: /queue/i })).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["name-e2", "name-e1"]);
  });
  it("stop all calls the player", () => {
    const p = mkPlayer();
    mount(frame(), p);
    fireEvent.click(screen.getByRole("button", { name: /stop all/i }));
    expect(spies.stopAll).toHaveBeenCalledOnce();
  });
});

describe("VoicePanel history", () => {
  const history = (): HTMLElement => screen.getByRole("list", { name: /history/i });
  it("shows name, kind, state and note, newest first", () => {
    mount(frame({
      entries: [
        entry("old", { createdAt: 1, name: "older" }),
        entry("new", { createdAt: 2, name: "newer", kind: "blocked", state: "skipped", hasAudio: false, note: "no key" }),
      ],
    }));
    const rows = within(history()).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("newer");
    expect(rows[0]?.textContent).toContain("blocked");
    expect(rows[0]?.textContent).toContain("skipped");
    expect(rows[0]?.textContent).toContain("no key");
    expect(rows[1]?.textContent).toContain("older");
    expect(rows[1]?.textContent).toContain("finished");
    expect(rows[1]?.textContent).toContain("ready");
  });
  it("offers replay on every ready row, with or without audio, and on no other", () => {
    mount(frame({
      entries: [
        entry("a", { createdAt: 3, hasAudio: true }),
        entry("b", { createdAt: 2, hasAudio: false }),
        entry("c", { createdAt: 1, hasAudio: false, state: "skipped" }),
      ],
    }));
    const [first, second, third] = within(history()).getAllByRole("listitem");
    expect(within(first!).queryByRole("button", { name: /replay/i })).not.toBeNull();
    expect(within(second!).queryByRole("button", { name: /replay/i })).not.toBeNull();
    expect(within(third!).queryByRole("button", { name: /replay/i })).toBeNull();
  });
  it("replay calls the player with the entry id", () => {
    const p = mkPlayer();
    mount(frame({ enabled: true, sessions: ["s1"], entries: [entry("a")] }), p);
    fireEvent.click(screen.getByRole("button", { name: /replay/i }));
    expect(spies.replay).toHaveBeenCalledWith("a");
  });
  it("enables replay when master is on and the entry's session is enabled", () => {
    mount(frame({ enabled: true, sessions: ["s1"], entries: [entry("a")] }));
    const btn = screen.getByRole<HTMLButtonElement>("button", { name: /replay/i });
    expect(btn.disabled).toBe(false);
    expect(btn.getAttribute("title")).toBeNull();
  });
  it("disables replay, with a reason, when the entry's session is not enabled", () => {
    mount(frame({ enabled: true, sessions: ["other"], entries: [entry("a")] }));
    const btn = screen.getByRole<HTMLButtonElement>("button", { name: /replay/i });
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("title")).toMatch(/voice on/i);
    fireEvent.click(btn);
    expect(spies.replay).not.toHaveBeenCalled();
  });
  it("disables replay when the master is off", () => {
    mount(frame({ enabled: false, sessions: ["s1"], entries: [entry("a")] }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /replay/i }).disabled).toBe(true);
  });
  it("omits notes that are null", () => {
    mount(frame({ entries: [entry("a", { note: null })] }));
    expect(within(history()).getByRole("listitem").children).toHaveLength(1);
  });
});

describe("VoicePanel failures", () => {
  it("shows the error when the master call rejects", async () => {
    vi.mocked(api.voice.master).mockRejectedValueOnce(new Error("HTTP 500"));
    mount(frame());
    fireEvent.click(screen.getByRole("switch", { name: /master/i }));
    expect((await screen.findByRole("alert")).textContent).toContain("HTTP 500");
  });
  it("shows the error when the mode call rejects", async () => {
    vi.mocked(api.voice.mode).mockRejectedValueOnce(new Error("HTTP 400"));
    mount(frame({ keys: { openrouter: true, soniox: false } }));
    fireEvent.change(screen.getByRole("combobox", { name: /mode/i }), { target: { value: "verbatim" } });
    expect((await screen.findByRole("alert")).textContent).toContain("HTTP 400");
  });
});

describe("SideRail voice button", () => {
  const rail = (f: VoiceFrame, p: PlayerHandle = mkPlayer()) => render(
    <VoiceContext.Provider value={{ frame: f, player: p }}>
      <SideRail diagnostics={null} streamDown={false} attention={{}} boards={[]} envs={{}}
                activeBoardId="b1" showUnassigned={false} onOpen={vi.fn()} onFixIssues={vi.fn()} />
    </VoiceContext.Provider>,
  );
  it("opens and closes the voice panel", () => {
    rail(frame({ enabled: true, sessions: ["s1", "s2"] }));
    const btn = screen.getByRole("button", { name: "Voice: on, 2 sessions" });
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.getAttribute("aria-controls")).toBe("voice-panel");
    fireEvent.click(btn);
    expect(document.getElementById("voice-panel")).not.toBeNull();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByTitle("Collapse"));
    expect(document.getElementById("voice-panel")).toBeNull();
  });
  it("states master off in its label", () => {
    rail(frame({ enabled: false, sessions: ["s1"] }));
    expect(screen.getByRole("button", { name: "Voice: off, 1 session" })).toBeTruthy();
  });
  it("announces a locked sound while a session has voice on and the player is locked", () => {
    rail(frame({ enabled: true, sessions: ["s1"] }), mkPlayer({ unlocked: false }));
    expect(screen.getByRole("button", { name: "Voice: on, 1 session, sound locked" })).toBeTruthy();
    expect(screen.queryByTestId("voice-locked-mark")).not.toBeNull();
  });
  it("stops announcing it once unlocked", () => {
    rail(frame({ enabled: true, sessions: ["s1"] }), mkPlayer({ unlocked: true }));
    expect(screen.getByRole("button", { name: "Voice: on, 1 session" })).toBeTruthy();
    expect(screen.queryByTestId("voice-locked-mark")).toBeNull();
  });
  it("does not announce it while the master is off, even with a session on", () => {
    rail(frame({ enabled: false, sessions: ["s1"] }), mkPlayer({ unlocked: false }));
    expect(screen.getByRole("button", { name: "Voice: off, 1 session" })).toBeTruthy();
    expect(screen.queryByTestId("voice-locked-mark")).toBeNull();
  });
  it("does not announce it while no session has voice on", () => {
    rail(frame({ enabled: true, sessions: [] }), mkPlayer({ unlocked: false }));
    expect(screen.getByRole("button", { name: "Voice: on, 0 sessions" })).toBeTruthy();
  });
});
